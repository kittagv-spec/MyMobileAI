import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';
import {createServer as createViteServer} from 'vite';
import {
  executeWebSearch,
  NoSearchProviderError,
  resolveProviderChain,
  SearchProviderError,
} from './src/lib/websearch.ts';
import type {WebSearchProvidersConfig} from './src/lib/websearch.ts';
import type {SearchBackendId, WebSearchProviderId} from './src/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const isProduction =
  process.env.NODE_ENV === 'production' || process.argv.includes('--production');

const PINNED_PROVIDER = (() => {
  const v = (process.env.WEB_SEARCH_PROVIDER || '').trim();
  const allowed: WebSearchProviderId[] = ['auto', 'tavily', 'serper', 'brave', 'searxng', 'public-web'];
  return allowed.includes(v as WebSearchProviderId) ? (v as WebSearchProviderId) : 'auto';
})();

// Server-side credential fallbacks. Client-supplied keys (from the Setup UI,
// stored in the device's localStorage) take precedence per-request; env vars
// keep the zero-config path working. Keys are never logged or echoed back.
const SEARCH_ENV = {
  tavilyApiKey: process.env.TAVILY_API_KEY,
  serperApiKey: process.env.SERPER_API_KEY,
  braveApiKey: process.env.BRAVE_SEARCH_API_KEY,
  searxngUrl: process.env.SEARXNG_URL,
};

const BACKEND_IDS: SearchBackendId[] = ['tavily', 'serper', 'brave', 'searxng', 'public-web'];

// Simple in-memory per-IP rate limiter for /api/web-search.
// Tracks request timestamps per IP and enforces a fixed window (60s) cap.
// Production deployments behind a reverse proxy should use the proxy's native
// rate limiting; this is a defense-in-depth layer for standalone/server mode.
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 10;
const rateLimitHits = new Map<string, number[]>();

function rateLimitCheck(ip: string): {allowed: boolean; remaining: number; resetMs: number} {
  const now = Date.now();
  const windowStart = now - RATE_LIMIT_WINDOW_MS;
  const hits = rateLimitHits.get(ip) || [];
  const validHits = hits.filter((t) => t > windowStart);
  if (validHits.length >= RATE_LIMIT_MAX_REQUESTS) {
    const oldest = Math.min(...validHits);
    return {allowed: false, remaining: 0, resetMs: oldest + RATE_LIMIT_WINDOW_MS};
  }
  validHits.push(now);
  rateLimitHits.set(ip, validHits);
  return {allowed: true, remaining: RATE_LIMIT_MAX_REQUESTS - validHits.length, resetMs: now + RATE_LIMIT_WINDOW_MS};
}

interface SanitizedProviderConfig {
  enabled?: boolean;
  apiKey?: string;
  endpoint?: string;
}

/** Whitelist + clamp client-supplied provider config. Anything unexpected is dropped.
 *  Output keys match WebSearchProvidersConfig (publicWeb camelCase). */
function sanitizeClientProviders(raw: unknown): WebSearchProvidersConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: Record<string, SanitizedProviderConfig> = {};
  const src = raw as Record<string, unknown>;
  for (const [key, value] of Object.entries(src)) {
    const canonical = key === 'publicWeb' || key === 'public-web' ? 'publicWeb' : key;
    if (!BACKEND_IDS.includes((canonical === 'publicWeb' ? 'public-web' : canonical) as SearchBackendId)) continue;
    if (!value || typeof value !== 'object') continue;
    const v = value as Record<string, unknown>;
    const cfg: SanitizedProviderConfig = {};
    if (typeof v.enabled === 'boolean') cfg.enabled = v.enabled;
    if (typeof v.apiKey === 'string' && v.apiKey.trim()) {
      cfg.apiKey = v.apiKey.trim().slice(0, 200);
    }
    if (typeof v.endpoint === 'string' && v.endpoint.trim()) {
      cfg.endpoint = v.endpoint.trim().slice(0, 500);
    }
    out[canonical] = cfg;
  }
  return Object.keys(out).length > 0 ? (out as WebSearchProvidersConfig) : undefined;
}

function describeSearchBackends(): string[] {
  try {
    const {chain} = resolveProviderChain({
      provider: PINNED_PROVIDER === 'auto' ? undefined : PINNED_PROVIDER,
      env: SEARCH_ENV,
    });
    return chain;
  } catch {
    return ['public-web'];
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({limit: '1mb'}));

  app.get('/kitta-mobile-ai.apk', (_req, res) => {
    const apkPath = path.resolve(__dirname, 'kitta-mobile-ai.apk');
    if (!fs.existsSync(apkPath)) {
      res.status(404).json({error: 'APK not built yet.'});
      return;
    }
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', 'attachment; filename="kitta-mobile-ai.apk"');
    res.sendFile(apkPath);
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      webSearchProvider: PINNED_PROVIDER === 'auto'
        ? `auto (${describeSearchBackends().join(' → ')})`
        : `${PINNED_PROVIDER} (fallback: public-web)`,
      webSearchBackends: describeSearchBackends(),
    });
  });

  app.post('/api/web-search', async (req, res) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const limit = rateLimitCheck(ip);
    if (!limit.allowed) {
      res.setHeader('Retry-After', Math.ceil((limit.resetMs - Date.now()) / 1000));
      res.status(429).json({
        error: 'Rate limit exceeded. Please slow down and try again later.',
        retryAfter: Math.ceil((limit.resetMs - Date.now()) / 1000),
      });
      return;
    }

    const rawQuery = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
    const topic = typeof req.body?.topic === 'string' ? req.body.topic : 'general';
    const depth = typeof req.body?.depth === 'string' ? req.body.depth : 'advanced';
    const providerRaw = typeof req.body?.provider === 'string' ? req.body.provider.trim() : '';
    const provider: WebSearchProviderId =
      providerRaw === 'tavily' ||
      providerRaw === 'serper' ||
      providerRaw === 'brave' ||
      providerRaw === 'searxng' ||
      providerRaw === 'public-web'
        ? providerRaw
        : 'auto';

    if (!rawQuery || rawQuery.length > 500) {
      res.status(400).json({error: 'Please provide a search query between 1 and 500 characters.'});
      return;
    }

    try {
      const outcome = await executeWebSearch(rawQuery, topic, depth, {
        provider,
        providers: sanitizeClientProviders(req.body?.providers),
        env: SEARCH_ENV,
        maxResults: 6,
      });
      res.json({
        provider: outcome.provider,
        answer: outcome.answer,
        results: outcome.results,
      });
    } catch (err) {
      if (err instanceof NoSearchProviderError) {
        res.status(503).json({error: err.message});
        return;
      }
      if (err instanceof SearchProviderError && err.provider === 'input') {
        res.status(400).json({error: err.message});
        return;
      }
      const message = err instanceof Error ? err.message : 'Web search failed.';
      res.status(502).json({error: message});
    }
  });

  // Unknown /api/* routes must return JSON 404 — never the SPA index.html.
  app.use('/api', (_req, res) => {
    res.status(404).json({error: 'API route not found.'});
  });

  if (!isProduction) {
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Kitta Mobile AI server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
