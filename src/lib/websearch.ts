// Isomorphic web-search core shared by the Node server (/api/web-search),
// the browser/native client fallback path, and the regression test suite.
// No Node- or React-specific imports — fetch/AbortSignal only.

import type {SearchBackendId, WebSearchProviderId, WebSource} from '../types';

export type {SearchBackendId} from '../types';

export const SEARCH_BACKEND_ORDER: SearchBackendId[] = [
  'tavily',
  'serper',
  'brave',
  'searxng',
  'public-web',
];

export interface ProviderRuntimeConfig {
  enabled?: boolean;
  apiKey?: string;
  endpoint?: string;
}

export interface WebSearchProvidersConfig {
  tavily?: ProviderRuntimeConfig;
  serper?: ProviderRuntimeConfig;
  brave?: ProviderRuntimeConfig;
  searxng?: ProviderRuntimeConfig;
  publicWeb?: ProviderRuntimeConfig;
}

/** Server-side environment fallbacks (never sent to the client). */
export interface SearchEnvFallback {
  tavilyApiKey?: string;
  serperApiKey?: string;
  braveApiKey?: string;
  searxngUrl?: string;
}

export interface WebSearchExecutionConfig {
  provider?: WebSearchProviderId;
  providers?: WebSearchProvidersConfig;
  env?: SearchEnvFallback;
  signal?: AbortSignal;
  maxResults?: number;
}

export interface NormalizedSearchSource extends WebSource {
  publishedAt?: string;
  provider?: string;
}

export interface WebSearchOutcome {
  provider: SearchBackendId | 'native-public-web';
  answer: string;
  results: NormalizedSearchSource[];
  /** Sanitized per-provider attempt log (never contains credentials). */
  attempts: string[];
}

export class SearchProviderError extends Error {
  readonly provider: string;
  readonly status?: number;

  constructor(provider: string, message: string, status?: number) {
    super(message);
    this.name = 'SearchProviderError';
    this.provider = provider;
    this.status = status;
  }
}

export class NoSearchProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NoSearchProviderError';
  }
}

const PROVIDER_TIMEOUT_MS = 12000;
const MAX_SNIPPET_CHARS = 700;
const MAX_ANSWER_CHARS = 2000;

function linkSignals(signals: AbortSignal[]): AbortSignal {
  const anyFn = (AbortSignal as unknown as {any?: (signals: AbortSignal[]) => AbortSignal}).any;
  if (typeof anyFn === 'function') {
    return anyFn.call(AbortSignal, signals);
  }
  const ctrl = new AbortController();
  for (const s of signals) {
    if (s.aborted) {
      ctrl.abort(s.reason);
      break;
    }
    s.addEventListener('abort', () => ctrl.abort(s.reason), {once: true});
  }
  return ctrl.signal;
}

function providerSignal(caller?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(PROVIDER_TIMEOUT_MS);
  return caller ? linkSignals([caller, timeout]) : timeout;
}

async function fetchJson(url: string, init: RequestInit, provider: string): Promise<unknown> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new SearchProviderError(
      provider,
      `${provider} HTTP ${res.status}${errText ? `: ${errText.slice(0, 140)}` : ''}`,
      res.status,
    );
  }
  try {
    return await res.json();
  } catch {
    throw new SearchProviderError(provider, `${provider} returned malformed JSON`);
  }
}

function cleanText(input: unknown, max = MAX_SNIPPET_CHARS): string {
  return String(input || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function isHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

/** Normalize a URL for deduplication: lowercase scheme/host, drop hash,
 *  tracking params, and trailing slash. */
export function normalizeUrlForDedup(raw: string): string {
  try {
    const u = new URL(raw);
    u.hash = '';
    u.protocol = u.protocol.toLowerCase();
    u.hostname = u.hostname.toLowerCase();
    for (const key of [...u.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid|mc_cid|mc_eid)/i.test(key)) u.searchParams.delete(key);
    }
    u.pathname = u.pathname.replace(/\/+$/, '') || '/';
    let s = u.toString();
    if (s.endsWith('/')) s = s.slice(0, -1);
    return s;
  } catch {
    return raw.trim().toLowerCase();
  }
}

export function dedupeSearchSources(
  sources: NormalizedSearchSource[],
  maxResults = 6,
): NormalizedSearchSource[] {
  const seen = new Set<string>();
  const out: NormalizedSearchSource[] = [];
  for (const s of sources) {
    if (!s || !isHttpUrl(s.url)) continue;
    const key = normalizeUrlForDedup(s.url);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= maxResults) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Provider response parsers (pure functions — unit-testable without network)
// ---------------------------------------------------------------------------

export function parseTavilyPayload(
  data: unknown,
  provider = 'tavily',
): {answer: string; results: NormalizedSearchSource[]} {
  const d = data as {
    answer?: unknown;
    results?: Array<{title?: unknown; url?: unknown; content?: unknown; published_date?: unknown}>;
  };
  if (!d || typeof d !== 'object' || !Array.isArray(d.results)) {
    throw new SearchProviderError(provider, 'Tavily response missing results array');
  }
  return {
    answer: cleanText(d.answer ?? '', MAX_ANSWER_CHARS),
    results: d.results.slice(0, 8).map((item) => ({
      title: cleanText(item?.title || item?.url || 'Web source', 160),
      url: String(item?.url || '').trim(),
      content: cleanText(item?.content, MAX_SNIPPET_CHARS),
      publishedAt: item?.published_date ? String(item.published_date) : undefined,
      provider,
    })),
  };
}

export function parseSerperPayload(
  data: unknown,
  provider = 'serper',
): {answer: string; results: NormalizedSearchSource[]} {
  const d = data as {
    answerBox?: {answer?: unknown; title?: unknown; link?: unknown};
    organic?: Array<{title?: unknown; link?: unknown; snippet?: unknown; date?: unknown}>;
    news?: Array<{title?: unknown; link?: unknown; snippet?: unknown; date?: unknown}>;
  };
  if (!d || typeof d !== 'object') {
    throw new SearchProviderError(provider, 'Serper response is not an object');
  }
  const results: NormalizedSearchSource[] = [];
  const push = (item: {title?: unknown; link?: unknown; snippet?: unknown; date?: unknown}) => {
    results.push({
      title: cleanText(item?.title || item?.link || 'Web source', 160),
      url: String(item?.link || '').trim(),
      content: cleanText(item?.snippet, MAX_SNIPPET_CHARS),
      publishedAt: item?.date ? String(item.date) : undefined,
      provider,
    });
  };
  for (const item of d.organic || []) push(item);
  for (const item of d.news || []) push(item);
  return {
    answer: cleanText(d.answerBox?.answer ?? '', MAX_ANSWER_CHARS),
    results,
  };
}

export function parseBravePayload(
  data: unknown,
  provider = 'brave',
): {answer: string; results: NormalizedSearchSource[]} {
  const d = data as {
    web?: {results?: Array<{title?: unknown; url?: unknown; description?: unknown; page_age?: unknown}>};
  };
  if (!d || typeof d !== 'object' || !d.web || !Array.isArray(d.web.results)) {
    throw new SearchProviderError(provider, 'Brave response missing web.results array');
  }
  return {
    answer: '',
    results: d.web.results.slice(0, 8).map((item) => ({
      title: cleanText(item?.title || item?.url || 'Web source', 160),
      url: String(item?.url || '').trim(),
      content: cleanText(item?.description, MAX_SNIPPET_CHARS),
      publishedAt: item?.page_age ? String(item.page_age) : undefined,
      provider,
    })),
  };
}

export function parseSearxngPayload(
  data: unknown,
  provider = 'searxng',
): {answer: string; results: NormalizedSearchSource[]} {
  const d = data as {
    answers?: Array<{answer?: unknown; url?: unknown}>;
    results?: Array<{title?: unknown; url?: unknown; content?: unknown; publishedDate?: unknown; engine?: unknown}>;
  };
  if (!d || typeof d !== 'object' || !Array.isArray(d.results)) {
    throw new SearchProviderError(provider, 'SearXNG response missing results array');
  }
  return {
    answer: cleanText(d.answers?.[0]?.answer ?? '', MAX_ANSWER_CHARS),
    results: d.results.slice(0, 8).map((item) => ({
      title: cleanText(item?.title || item?.url || 'Web source', 160),
      url: String(item?.url || '').trim(),
      content: cleanText(item?.content, MAX_SNIPPET_CHARS),
      publishedAt: item?.publishedDate ? String(item.publishedDate) : undefined,
      provider: item?.engine ? `${provider}:${String(item.engine)}` : provider,
    })),
  };
}

// ---------------------------------------------------------------------------
// Provider executors
// ---------------------------------------------------------------------------

interface ExecContext {
  query: string;
  topic: string;
  depth: string;
  maxResults: number;
  signal?: AbortSignal;
  apiKey?: string;
  endpoint?: string;
}

type ProviderExecutor = (ctx: ExecContext) => Promise<{answer: string; results: NormalizedSearchSource[]}>;

async function execTavily(ctx: ExecContext): Promise<{answer: string; results: NormalizedSearchSource[]}> {
  if (!ctx.apiKey) throw new SearchProviderError('tavily', 'Tavily API key not configured');
  const data = await fetchJson(
    'https://api.tavily.com/search',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ctx.apiKey}`,
      },
      body: JSON.stringify({
        query: ctx.query,
        topic: ctx.topic === 'news' || ctx.topic === 'finance' ? ctx.topic : 'general',
        search_depth: ctx.depth === 'basic' ? 'basic' : 'advanced',
        max_results: ctx.maxResults,
        include_answer: true,
        include_raw_content: false,
      }),
      signal: providerSignal(ctx.signal),
    },
    'tavily',
  );
  const parsed = parseTavilyPayload(data);
  return {answer: parsed.answer, results: parsed.results.slice(0, ctx.maxResults)};
}

async function execSerper(ctx: ExecContext): Promise<{answer: string; results: NormalizedSearchSource[]}> {
  if (!ctx.apiKey) throw new SearchProviderError('serper', 'Serper API key not configured');
  const isNews = ctx.topic === 'news';
  const data = await fetchJson(
    'https://google.serper.dev/search',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-KEY': ctx.apiKey,
      },
      body: JSON.stringify({
        q: ctx.query,
        num: ctx.maxResults,
        gl: 'us',
        hl: 'en',
        ...(isNews ? {type: 'news'} : {}),
      }),
      signal: providerSignal(ctx.signal),
    },
    'serper',
  );
  const parsed = parseSerperPayload(data);
  return {answer: parsed.answer, results: parsed.results.slice(0, ctx.maxResults)};
}

async function execBrave(ctx: ExecContext): Promise<{answer: string; results: NormalizedSearchSource[]}> {
  if (!ctx.apiKey) throw new SearchProviderError('brave', 'Brave Search API key not configured');
  const url =
    'https://api.search.brave.com/res/v1/web/search' +
    `?q=${encodeURIComponent(ctx.query)}&count=${ctx.maxResults}`;
  const data = await fetchJson(
    url,
    {
      headers: {
        Accept: 'application/json',
        'X-Subscription-Token': ctx.apiKey,
      },
      signal: providerSignal(ctx.signal),
    },
    'brave',
  );
  const parsed = parseBravePayload(data);
  return {answer: parsed.answer, results: parsed.results.slice(0, ctx.maxResults)};
}

function validateSearxngEndpoint(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new SearchProviderError('searxng', 'SearXNG endpoint is not a valid URL');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new SearchProviderError('searxng', 'SearXNG endpoint must be http(s)');
  }
  if (u.username || u.password) {
    throw new SearchProviderError('searxng', 'SearXNG endpoint must not embed credentials');
  }
  return u.toString().replace(/\/+$/, '');
}

async function execSearxng(ctx: ExecContext): Promise<{answer: string; results: NormalizedSearchSource[]}> {
  if (!ctx.endpoint) throw new SearchProviderError('searxng', 'SearXNG endpoint not configured');
  const base = validateSearxngEndpoint(ctx.endpoint);
  const url =
    `${base}/search?q=${encodeURIComponent(ctx.query)}` +
    `&format=json&language=auto&safesearch=1`;
  const data = await fetchJson(
    url,
    {
      headers: {'Accept': 'application/json', 'User-Agent': 'Kitta-Mobile-AI/5.1'},
      signal: providerSignal(ctx.signal),
    },
    'searxng',
  );
  const parsed = parseSearxngPayload(data);
  return {answer: parsed.answer, results: parsed.results.slice(0, ctx.maxResults)};
}

function detectWikiLang(query: string): string {
  if (/[\u0C80-\u0CFF]/.test(query)) return 'kn';
  if (/[\u0900-\u097F]/.test(query)) return 'hi';
  return 'en';
}

async function execPublicWeb(ctx: ExecContext): Promise<{answer: string; results: NormalizedSearchSource[]}> {
  const sources: NormalizedSearchSource[] = [];
  let synthesizedAnswer = '';
  const wikiLang = detectWikiLang(ctx.query);
  const limit = Math.min(Math.max(ctx.maxResults, 2), 6);

  const [ddgRes, wikiRes] = await Promise.allSettled([
    fetchJson(
      `https://api.duckduckgo.com/?q=${encodeURIComponent(ctx.query)}&format=json&no_html=1&skip_disambig=1`,
      {
        headers: {'User-Agent': 'Kitta-Mobile-AI/5.1'},
        signal: providerSignal(ctx.signal),
      },
      'public-web:ddg',
    ).catch(() => null),
    fetchJson(
      `https://${wikiLang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(ctx.query)}&srlimit=${limit}&format=json&origin=*`,
      {
        headers: {'User-Agent': 'Kitta-Mobile-AI/5.1'},
        signal: providerSignal(ctx.signal),
      },
      'public-web:wiki',
    ).catch(() => null),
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
      synthesizedAnswer = cleanText(ddg.Answer, MAX_ANSWER_CHARS);
    } else if (ddg.AbstractText) {
      synthesizedAnswer = cleanText(ddg.AbstractText, MAX_ANSWER_CHARS);
      if (ddg.AbstractURL) {
        sources.push({
          title: cleanText(ddg.Heading || 'Reference Summary', 160),
          url: String(ddg.AbstractURL),
          content: cleanText(ddg.AbstractText),
          provider: 'public-web',
        });
      }
    }

    const flatTopics: Array<{Text?: string; FirstURL?: string}> = [];
    for (const item of ddg.RelatedTopics || []) {
      if (item.Topics && Array.isArray(item.Topics)) flatTopics.push(...item.Topics);
      else flatTopics.push(item);
    }
    for (const topic of flatTopics.slice(0, 2)) {
      if (topic.Text && topic.FirstURL) {
        sources.push({
          title: cleanText(topic.Text.split(' - ')[0], 90),
          url: String(topic.FirstURL),
          content: cleanText(topic.Text, 450),
          provider: 'public-web',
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
      const cleanSnippet = cleanText(hit.snippet);
      const wikiUrl = `https://${wikiLang}.wikipedia.org/wiki/${encodeURIComponent(String(hit.title).replace(/ /g, '_'))}`;
      if (!sources.some((s) => s.url === wikiUrl)) {
        sources.push({
          title: `${cleanText(hit.title, 120)} — Wikipedia (${wikiLang.toUpperCase()})`,
          url: wikiUrl,
          content: cleanSnippet,
          provider: 'public-web',
        });
      }
    }
    if (!synthesizedAnswer && hits[0]) {
      synthesizedAnswer = `${cleanText(hits[0].title, 120)}: ${cleanText(hits[0].snippet)}`;
    }
  }

  if (!synthesizedAnswer && sources.length === 0) {
    throw new SearchProviderError('public-web', 'Public web sources returned no data');
  }
  return {answer: synthesizedAnswer, results: sources};
}

const EXECUTORS: Record<SearchBackendId, ProviderExecutor> = {
  tavily: execTavily,
  serper: execSerper,
  brave: execBrave,
  searxng: execSearxng,
  'public-web': execPublicWeb,
};

// ---------------------------------------------------------------------------
// Provider chain resolution
// ---------------------------------------------------------------------------

function cfgKey(id: SearchBackendId): keyof WebSearchProvidersConfig {
  return id === 'public-web' ? 'publicWeb' : (id as keyof WebSearchProvidersConfig);
}

function isProviderConfigured(id: SearchBackendId, cfg?: ProviderRuntimeConfig, env?: SearchEnvFallback): boolean {
  if (cfg?.enabled === false) return false;
  switch (id) {
    case 'tavily':
      return Boolean((cfg?.apiKey || '').trim() || (env?.tavilyApiKey || '').trim());
    case 'serper':
      return Boolean((cfg?.apiKey || '').trim() || (env?.serperApiKey || '').trim());
    case 'brave':
      return Boolean((cfg?.apiKey || '').trim() || (env?.braveApiKey || '').trim());
    case 'searxng':
      return Boolean((cfg?.endpoint || '').trim() || (env?.searxngUrl || '').trim());
    case 'public-web':
      // enabled === false already returned above — public-web needs no credential.
      return true;
  }
}

/**
 * Resolve the ordered provider chain for a request.
 * - provider 'auto' (or unset): every enabled+configured provider in priority order.
 * - pinned provider: that provider first, then public-web as fallback (unless the
 *   pinned provider IS public-web or public-web is disabled).
 */
export function resolveProviderChain(config: WebSearchExecutionConfig): {
  chain: SearchBackendId[];
  credentials: Partial<Record<SearchBackendId, {apiKey?: string; endpoint?: string}>>;
} {
  const providers = config.providers || {};
  const env = config.env;
  const pinned = config.provider && config.provider !== 'auto' ? config.provider : null;

  const credentials: Partial<Record<SearchBackendId, {apiKey?: string; endpoint?: string}>> = {};
  const chain: SearchBackendId[] = [];

  const consider = (id: SearchBackendId) => {
    const cfg = providers[cfgKey(id)];
    if (!isProviderConfigured(id, cfg, env)) return;
    credentials[id] = {
      apiKey: (cfg?.apiKey || '').trim() || undefined,
      endpoint: undefined,
    };
    if (id === 'tavily') credentials[id]!.apiKey = credentials[id]!.apiKey || env?.tavilyApiKey?.trim() || undefined;
    if (id === 'serper') credentials[id]!.apiKey = credentials[id]!.apiKey || env?.serperApiKey?.trim() || undefined;
    if (id === 'brave') credentials[id]!.apiKey = credentials[id]!.apiKey || env?.braveApiKey?.trim() || undefined;
    if (id === 'searxng') {
      credentials[id] = {
        endpoint: (cfg?.endpoint || '').trim() || env?.searxngUrl?.trim() || undefined,
      };
    }
    chain.push(id);
  };

  if (pinned) {
    consider(pinned);
    if (pinned !== 'public-web') {
      const pwCfg = providers.publicWeb;
      if (pwCfg?.enabled !== false) chain.push('public-web');
    }
    if (!chain.includes(pinned)) {
      throw new NoSearchProviderError(
        `Search provider "${pinned}" is not configured or is disabled.`,
      );
    }
  } else {
    for (const id of SEARCH_BACKEND_ORDER) consider(id);
  }

  if (chain.length === 0) {
    throw new NoSearchProviderError('No web search provider is configured or enabled.');
  }
  return {chain, credentials};
}

/**
 * Execute a web search across the resolved provider chain.
 * Tries providers in order; the first provider returning usable results wins.
 * Provider errors are collected (sanitized — never include credentials) and the
 * next provider is attempted. Throws when every provider fails.
 */
export async function executeWebSearch(
  query: string,
  topic: string,
  depth: string,
  config: WebSearchExecutionConfig = {},
): Promise<WebSearchOutcome> {
  const trimmed = query.trim();
  if (!trimmed || trimmed.length > 500) {
    throw new SearchProviderError('input', 'Please provide a search query between 1 and 500 characters.');
  }
  const maxResults = Math.min(Math.max(config.maxResults ?? 6, 1), 8);
  const {chain, credentials} = resolveProviderChain(config);
  const attempts: string[] = [];

  for (const id of chain) {
    const cred = credentials[id] || {};
    try {
      const raw = await EXECUTORS[id]({
        query: trimmed,
        topic,
        depth,
        maxResults,
        signal: config.signal,
        apiKey: cred.apiKey,
        endpoint: cred.endpoint,
      });
      const results = dedupeSearchSources(raw.results, maxResults);
      if (results.length === 0 && !raw.answer) {
        attempts.push(`${id}: no results`);
        continue;
      }
      return {
        provider: id,
        answer: raw.answer,
        results,
        attempts,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Never propagate anything that could contain a credential.
      const safe = cred.apiKey ? msg.split(cred.apiKey).join('***') : msg;
      attempts.push(`${id}: ${safe.slice(0, 160)}`);
    }
  }

  throw new SearchProviderError(
    'all',
    `Web search failed — ${attempts.join('; ') || 'no provider produced results'}`,
  );
}

// ---------------------------------------------------------------------------
// Native Android bridge payload handling
// ---------------------------------------------------------------------------

export interface NativeSearchPayload {
  answer: string;
  results: NormalizedSearchSource[];
}

/**
 * Validate and normalize the JSON string returned by
 * KittaAndroid.webSearchJson(). Throws on malformed payloads or explicit
 * provider errors so failures propagate instead of being silently swallowed.
 */
export function parseNativeSearchJson(raw: string): NativeSearchPayload {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new SearchProviderError('native-public-web', 'Native search bridge returned malformed JSON');
  }
  const d = data as {error?: unknown; answer?: unknown; results?: unknown; provider?: unknown};
  if (!d || typeof d !== 'object' || Array.isArray(d)) {
    throw new SearchProviderError('native-public-web', 'Native search bridge returned an invalid payload');
  }
  if (typeof d.error === 'string' && d.error.trim()) {
    throw new SearchProviderError('native-public-web', d.error.trim().slice(0, 200));
  }
  const rawResults = Array.isArray(d.results) ? d.results : [];
  const results: NormalizedSearchSource[] = rawResults.slice(0, 8).map((item) => {
    const r = item as {title?: unknown; url?: unknown; snippet?: unknown; content?: unknown; publishedAt?: unknown};
    return {
      title: cleanText(r?.title || r?.url || 'Web source', 160),
      url: String(r?.url || '').trim(),
      content: cleanText(r?.snippet ?? r?.content, MAX_SNIPPET_CHARS),
      publishedAt: r?.publishedAt ? String(r.publishedAt) : undefined,
      provider: 'native-public-web',
    };
  });
  return {
    answer: cleanText(d.answer ?? '', MAX_ANSWER_CHARS),
    results: dedupeSearchSources(results, 8),
  };
}
