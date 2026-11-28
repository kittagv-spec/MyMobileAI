import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';
import {createServer as createViteServer} from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

interface WebSearchSource {
  title: string;
  url: string;
  content: string;
}

interface WebSearchResponse {
  provider: 'tavily' | 'public-web';
  answer: string;
  results: WebSearchSource[];
}

function stripHtmlTags(input: string): string {
  return String(input || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

async function searchWithTavily(
  query: string,
  topic: string,
  depth: string,
  apiKey: string,
): Promise<WebSearchResponse> {
  const response = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      query,
      topic: topic === 'news' || topic === 'finance' ? topic : 'general',
      search_depth: depth === 'basic' ? 'basic' : 'advanced',
      max_results: 4,
      include_answer: true,
      include_raw_content: false,
    }),
    signal: AbortSignal.timeout(12000),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`Tavily HTTP ${response.status}${errText ? `: ${errText.slice(0, 140)}` : ''}`);
  }

  const data = (await response.json()) as {
    answer?: string;
    results?: Array<{title?: string; url?: string; content?: string}>;
  };

  return {
    provider: 'tavily',
    answer: String(data.answer || '').trim(),
    results: (data.results || []).slice(0, 4).map((item) => ({
      title: String(item.title || item.url || 'Web source').trim(),
      url: String(item.url || '').trim(),
      content: String(item.content || '').trim().slice(0, 700),
    })),
  };
}

async function searchWithPublicWeb(query: string): Promise<WebSearchResponse> {
  const sources: WebSearchSource[] = [];
  let synthesizedAnswer = '';

  const hasKannada = /[\u0C80-\u0CFF]/.test(query);
  const hasDevanagari = /[\u0900-\u097F]/.test(query);
  const wikiLang = hasKannada ? 'kn' : hasDevanagari ? 'hi' : 'en';

  const [ddgRes, wikiRes] = await Promise.allSettled([
    fetch(
      `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`,
      {
        headers: {'User-Agent': 'Kitta-Mobile-AI/5.1'},
        signal: AbortSignal.timeout(8000),
      },
    ).then((r) => (r.ok ? r.json() : null)),
    fetch(
      `https://${wikiLang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=3&format=json&origin=*`,
      {
        headers: {'User-Agent': 'Kitta-Mobile-AI/5.1'},
        signal: AbortSignal.timeout(8000),
      },
    ).then((r) => (r.ok ? r.json() : null)),
  ]);

  if (ddgRes.status === 'fulfilled' && ddgRes.value) {
    const ddg = ddgRes.value as {
      AbstractText?: string;
      AbstractURL?: string;
      Heading?: string;
      Answer?: string;
      RelatedTopics?: Array<{Text?: string; FirstURL?: string; Topics?: Array<{Text?: string; FirstURL?: string}>}>;
    };
    if (ddg.Answer) {
      synthesizedAnswer = String(ddg.Answer).trim();
    } else if (ddg.AbstractText) {
      synthesizedAnswer = String(ddg.AbstractText).trim();
      if (ddg.AbstractURL) {
        sources.push({
          title: ddg.Heading || 'Reference Summary',
          url: ddg.AbstractURL,
          content: ddg.AbstractText.slice(0, 650),
        });
      }
    }

    const flatTopics: Array<{Text?: string; FirstURL?: string}> = [];
    for (const item of ddg.RelatedTopics || []) {
      if (item.Topics && Array.isArray(item.Topics)) {
        flatTopics.push(...item.Topics);
      } else {
        flatTopics.push(item);
      }
    }

    for (const topic of flatTopics.slice(0, 2)) {
      if (topic.Text && topic.FirstURL) {
        sources.push({
          title: topic.Text.split(' - ')[0].slice(0, 90),
          url: topic.FirstURL,
          content: topic.Text.slice(0, 450),
        });
      }
    }
  }

  if (wikiRes.status === 'fulfilled' && wikiRes.value) {
    const wiki = wikiRes.value as {
      query?: {search?: Array<{title: string; snippet: string; pageid: number}>};
    };
    const hits = wiki.query?.search || [];
    for (const hit of hits.slice(0, 3)) {
      const cleanSnippet = stripHtmlTags(hit.snippet);
      const wikiUrl = `https://${wikiLang}.wikipedia.org/wiki/${encodeURIComponent(hit.title.replace(/ /g, '_'))}`;
      if (!sources.some((s) => s.url === wikiUrl)) {
        sources.push({
          title: `${hit.title} — Wikipedia (${wikiLang.toUpperCase()})`,
          url: wikiUrl,
          content: cleanSnippet,
        });
      }
    }
    if (!synthesizedAnswer && hits[0]) {
      synthesizedAnswer = `${hits[0].title}: ${stripHtmlTags(hits[0].snippet)}`;
    }
  }

  return {
    provider: 'public-web',
    answer: synthesizedAnswer,
    results: sources.slice(0, 4),
  };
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
      webSearchProvider: process.env.TAVILY_API_KEY?.trim() ? 'tavily' : 'public-web',
    });
  });

  app.post('/api/web-search', async (req, res) => {
    const rawQuery = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
    const topic = typeof req.body?.topic === 'string' ? req.body.topic : 'general';
    const depth = typeof req.body?.depth === 'string' ? req.body.depth : 'advanced';

    if (!rawQuery || rawQuery.length > 500) {
      res.status(400).json({error: 'Please provide a search query between 1 and 500 characters.'});
      return;
    }

    const tavilyKey = process.env.TAVILY_API_KEY?.trim();

    try {
      const data = tavilyKey
        ? await searchWithTavily(rawQuery, topic, depth, tavilyKey)
        : await searchWithPublicWeb(rawQuery);
      res.json(data);
    } catch (error) {
      try {
        const fallback = await searchWithPublicWeb(rawQuery);
        res.json(fallback);
      } catch (fallbackErr) {
        const message =
          fallbackErr instanceof Error
            ? fallbackErr.message
            : error instanceof Error
              ? error.message
              : 'Web search failed.';
        res.status(502).json({error: message});
      }
    }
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
