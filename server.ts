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

type SearchPortal = 'tavily' | 'serper' | 'brave' | 'searxng' | 'public-web';

interface WebSearchResponse {
  provider: SearchPortal;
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

async function searchWithSerper(query: string, apiKey: string): Promise<WebSearchResponse> {
  const response = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-KEY': apiKey,
    },
    body: JSON.stringify({q: query, num: 4}),
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) {
    throw new Error(`Serper HTTP ${response.status}`);
  }
  const data = (await response.json()) as {
    answerBox?: {answer?: string; snippet?: string};
    knowledgeGraph?: {description?: string};
    organic?: Array<{title?: string; link?: string; snippet?: string}>;
  };
  const answer = String(
    data.answerBox?.answer || data.answerBox?.snippet || data.knowledgeGraph?.description || '',
  ).trim();
  const results = (data.organic || []).slice(0, 4).map((item) => ({
    title: String(item.title || item.link || 'Web source').trim(),
    url: String(item.link || '').trim(),
    content: String(item.snippet || '').trim().slice(0, 700),
  }));
  return {provider: 'serper', answer, results};
}

async function searchWithBrave(query: string, apiKey: string): Promise<WebSearchResponse> {
  const response = await fetch(
    `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=4`,
    {
      headers: {
        Accept: 'application/json',
        'X-Subscription-Token': apiKey,
      },
      signal: AbortSignal.timeout(12000),
    },
  );
  if (!response.ok) {
    throw new Error(`Brave Search HTTP ${response.status}`);
  }
  const data = (await response.json()) as {
    web?: {results?: Array<{title?: string; url?: string; description?: string}>};
  };
  const results = (data.web?.results || []).slice(0, 4).map((item) => ({
    title: String(item.title || item.url || 'Web source').trim(),
    url: String(item.url || '').trim(),
    content: stripHtmlTags(item.description || '').slice(0, 700),
  }));
  return {
    provider: 'brave',
    answer: results[0]?.content || '',
    results,
  };
}

async function searchWithSearxng(query: string, baseUrl: string): Promise<WebSearchResponse> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const response = await fetch(
    `${cleanBase}/search?q=${encodeURIComponent(query)}&format=json`,
    {
      headers: {'User-Agent': 'Kitta-Mobile-AI/5.1'},
      signal: AbortSignal.timeout(12000),
    },
  );
  if (!response.ok) {
    throw new Error(`SearXNG HTTP ${response.status}`);
  }
  const data = (await response.json()) as {
    answers?: string[];
    results?: Array<{title?: string; url?: string; content?: string}>;
  };
  const results = (data.results || []).slice(0, 4).map((item) => ({
    title: String(item.title || item.url || 'Web source').trim(),
    url: String(item.url || '').trim(),
    content: stripHtmlTags(item.content || '').slice(0, 700),
  }));
  return {
    provider: 'searxng',
    answer: String(data.answers?.[0] || results[0]?.content || '').trim(),
    results,
  };
}

function getConfiguredPortals(): {
  availablePortals: SearchPortal[];
  defaultPortal: SearchPortal;
  tavilyKey: string;
  serperKey: string;
  braveKey: string;
  searxngUrl: string;
} {
  const tavilyKey = process.env.TAVILY_API_KEY?.trim() || '';
  const serperKey = process.env.SERPER_API_KEY?.trim() || '';
  const braveKey = process.env.BRAVE_SEARCH_API_KEY?.trim() || '';
  const searxngUrl = process.env.SEARXNG_URL?.trim() || '';

  const availablePortals: SearchPortal[] = [];
  if (tavilyKey) availablePortals.push('tavily');
  if (serperKey) availablePortals.push('serper');
  if (braveKey) availablePortals.push('brave');
  if (searxngUrl && /^https?:\/\//i.test(searxngUrl)) availablePortals.push('searxng');
  availablePortals.push('public-web');

  return {
    availablePortals,
    defaultPortal: availablePortals[0],
    tavilyKey,
    serperKey,
    braveKey,
    searxngUrl,
  };
}

function looksLikeMarketQuery(q: string): boolean {
  return /\b(share price|stock price|stock|stocks|share|shares|nifty|banknifty|sensex|nse|bse|equity|equities|market cap|ticker|ipo|dividend|etf|mutual fund|nav|forex|bitcoin|btc|eth|crypto|price of|quote|trading at)\b/i.test(
    q,
  );
}

function extractMarketEntity(q: string): string {
  return q
    .replace(
      /\b(what|is|are|the|current|today|todays|today's|live|latest|share|shares|stock|stocks|price|prices|value|rate|quote|trading|at|of|in|on|for|from|check|find|show|get|give|tell|me|please|now|currently|indian|india|company|ltd|limited|nse|bse|also|how|much|about)\b/gi,
      ' ',
    )
    .replace(/[?.,!:;]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractXmlTagValue(xml: string, tag: string): string {
  const m = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
  return m ? m[1].replace('<![CDATA[', '').replace(']]>', '').trim() : '';
}

function pickBestYahooSymbol(
  query: string,
  quotes: Array<{symbol?: string; exchange?: string; quoteType?: string}>,
): string | undefined {
  const lower = query.toLowerCase();
  const preferNse = /\b(nse|nifty|nsi|india|indian|inr|rs)\b/i.test(lower);
  const preferBse = /\b(bse|sensex)\b/i.test(lower);

  if (preferNse) {
    const nse = quotes.find((q) => (q.symbol || '').endsWith('.NS') || q.exchange === 'NSI');
    if (nse?.symbol) return nse.symbol;
  }
  if (preferBse) {
    const bse = quotes.find((q) => (q.symbol || '').endsWith('.BO') || q.exchange === 'BSE');
    if (bse?.symbol) return bse.symbol;
  }
  return quotes[0]?.symbol;
}

async function fetchYahooChartSummary(symbol: string): Promise<{
  summary: string;
  title: string;
  url: string;
  exchangeTag: string;
} | null> {
  const chartRes = await fetch(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=5m`,
    {
      headers: {'User-Agent': 'Mozilla/5.0'},
      signal: AbortSignal.timeout(7000),
    },
  );
  if (!chartRes.ok) return null;
  const chart = (await chartRes.json()) as {
    chart?: {
      result?: Array<{
        meta?: {
          regularMarketPrice?: number;
          chartPreviousClose?: number;
          regularMarketChangePercent?: number;
          regularMarketDayHigh?: number;
          regularMarketDayLow?: number;
          currency?: string;
          fullExchangeName?: string;
          exchangeName?: string;
          longName?: string;
          shortName?: string;
        };
      }>;
    };
  };
  const meta = chart.chart?.result?.[0]?.meta;
  if (!meta || typeof meta.regularMarketPrice !== 'number') return null;

  const name = meta.longName || meta.shortName || symbol;
  const exch = meta.fullExchangeName || meta.exchangeName || '';
  const pct =
    typeof meta.regularMarketChangePercent === 'number'
      ? `${meta.regularMarketChangePercent >= 0 ? '+' : ''}${meta.regularMarketChangePercent.toFixed(2)}%`
      : '';
  const summary =
    `${name} (${symbol}${exch ? `, ${exch}` : ''}): ${meta.regularMarketPrice} ${meta.currency || ''} ${pct ? `(${pct})` : ''}; day range ${meta.regularMarketDayLow ?? '—'}–${meta.regularMarketDayHigh ?? '—'}, prev close ${meta.chartPreviousClose ?? '—'}`.trim();
  return {
    summary,
    title: `${name} (${symbol}) Live Quote`,
    url: `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}`,
    exchangeTag: exch,
  };
}

async function searchWithPublicWeb(query: string): Promise<WebSearchResponse> {
  const sources: WebSearchSource[] = [];
  let synthesizedAnswer = '';
  const isMarket = looksLikeMarketQuery(query);

  const hasKannada = /[\u0C80-\u0CFF]/.test(query);
  const hasDevanagari = /[\u0900-\u097F]/.test(query);
  const wikiLang = hasKannada ? 'kn' : hasDevanagari ? 'hi' : 'en';
  const rssHl = hasKannada ? 'kn-IN' : hasDevanagari ? 'hi-IN' : 'en-IN';

  if (isMarket) {
    const entity = extractMarketEntity(query);
    let resolvedSymbol: string | undefined;
    if (/\bbank\s*nifty\b/i.test(query)) resolvedSymbol = '^NSEBANK';
    else if (/\bnifty(\s*50)?\b/i.test(query)) resolvedSymbol = '^NSEI';
    else if (/\bsensex\b/i.test(query)) resolvedSymbol = '^BSESN';

    try {
      if (!resolvedSymbol && entity) {
        const searchRes = await fetch(
          `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(entity)}&quotesCount=10&newsCount=0`,
          {
            headers: {'User-Agent': 'Mozilla/5.0'},
            signal: AbortSignal.timeout(7000),
          },
        );
        if (searchRes.ok) {
          const sJson = (await searchRes.json()) as {
            quotes?: Array<{symbol?: string; exchange?: string; quoteType?: string}>;
          };
          resolvedSymbol = pickBestYahooSymbol(query, sJson.quotes || []);
        }
        if (!resolvedSymbol && /\bnse\b/i.test(query) && /^[A-Za-z0-9&-]{2,15}$/.test(entity)) {
          resolvedSymbol = `${entity.toUpperCase()}.NS`;
        }
      }

      if (resolvedSymbol) {
        const quote = await fetchYahooChartSummary(resolvedSymbol);
        if (quote) {
          synthesizedAnswer = quote.summary;
          sources.push({
            title: quote.title,
            url: quote.url,
            content: quote.summary,
          });
          if (resolvedSymbol.endsWith('.NS')) {
            const cleanTicker = resolvedSymbol.replace(/\.NS$/i, '');
            sources.push({
              title: `${cleanTicker} — NSE India Quote`,
              url: `https://www.nseindia.com/get-quotes/equity?symbol=${encodeURIComponent(cleanTicker)}`,
              content: `Official NSE India equity quote page for ${cleanTicker}.`,
            });
          } else if (resolvedSymbol.endsWith('.BO')) {
            sources.push({
              title: `${resolvedSymbol} — Google Finance (BSE)`,
              url: `https://www.google.com/finance/quote/${encodeURIComponent(resolvedSymbol.replace(/\.BO$/i, ''))}:BOM`,
              content: `BSE India quote page on Google Finance for ${resolvedSymbol}.`,
            });
          }
        }
      }
    } catch {
      // Fall through to financial news RSS below (never Wikipedia)
    }
  }

  const newsQuery = isMarket ? `${query} stock market` : query;
  const [newsRes, ddgRes, wikiRes] = await Promise.allSettled([
    fetch(
      `https://news.google.com/rss/search?q=${encodeURIComponent(newsQuery)}&hl=${rssHl}&gl=IN&ceid=IN:en`,
      {
        headers: {'User-Agent': 'Kitta-Mobile-AI/5.1'},
        signal: AbortSignal.timeout(8000),
      },
    ).then((r) => (r.ok ? r.text() : null)),
    isMarket
      ? Promise.resolve(null)
      : fetch(
          `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`,
          {
            headers: {'User-Agent': 'Kitta-Mobile-AI/5.1'},
            signal: AbortSignal.timeout(8000),
          },
        ).then((r) => (r.ok ? r.json() : null)),
    isMarket
      ? Promise.resolve(null)
      : fetch(
          `https://${wikiLang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=3&format=json&origin=*`,
          {
            headers: {'User-Agent': 'Kitta-Mobile-AI/5.1'},
            signal: AbortSignal.timeout(8000),
          },
        ).then((r) => (r.ok ? r.json() : null)),
  ]);

  if (newsRes.status === 'fulfilled' && newsRes.value) {
    const matches = newsRes.value.match(/<item>[\s\S]*?<\/item>/gi) || [];
    for (const block of matches.slice(0, 3)) {
      const title = stripHtmlTags(extractXmlTagValue(block, 'title'));
      const link = extractXmlTagValue(block, 'link');
      const pubDate = extractXmlTagValue(block, 'pubDate');
      if (title && link && sources.length < 5) {
        sources.push({
          title,
          url: link,
          content: pubDate ? `${title} (${pubDate})` : title,
        });
        if (!synthesizedAnswer) {
          synthesizedAnswer = pubDate ? `${title} — ${pubDate}` : title;
        }
      }
    }
  }

  if (ddgRes.status === 'fulfilled' && ddgRes.value) {
    const ddg = ddgRes.value as {
      AbstractText?: string;
      AbstractURL?: string;
      Heading?: string;
      Answer?: string;
      RelatedTopics?: Array<{Text?: string; FirstURL?: string; Topics?: Array<{Text?: string; FirstURL?: string}>}>;
    };
    if (!synthesizedAnswer && ddg.Answer) {
      synthesizedAnswer = String(ddg.Answer).trim();
    } else if (ddg.AbstractText) {
      if (!synthesizedAnswer) synthesizedAnswer = String(ddg.AbstractText).trim();
      if (ddg.AbstractURL && sources.length < 5) {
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
      if (topic.Text && topic.FirstURL && sources.length < 5) {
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
      if (!sources.some((s) => s.url === wikiUrl) && sources.length < 6) {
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
    results: sources.slice(0, 5),
  };
}

async function startServer() {
  const app = express();
  app.use(express.json({limit: '1mb'}));

  app.use('/api', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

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
    const cfg = getConfiguredPortals();
    res.json({
      status: 'ok',
      webSearchProvider: cfg.defaultPortal,
      availablePortals: cfg.availablePortals,
    });
  });

  app.post('/api/web-search', async (req, res) => {
    const rawQuery = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
    const topic = typeof req.body?.topic === 'string' ? req.body.topic : 'general';
    const depth = typeof req.body?.depth === 'string' ? req.body.depth : 'advanced';
    const requestedPortal = typeof req.body?.portal === 'string' ? req.body.portal : 'auto';

    if (!rawQuery || rawQuery.length > 500) {
      res.status(400).json({error: 'Please provide a search query between 1 and 500 characters.'});
      return;
    }

    const cfg = getConfiguredPortals();
    const targetPortal: SearchPortal =
      requestedPortal !== 'auto' && cfg.availablePortals.includes(requestedPortal as SearchPortal)
        ? (requestedPortal as SearchPortal)
        : cfg.defaultPortal;

    try {
      let data: WebSearchResponse;
      if (targetPortal === 'tavily' && cfg.tavilyKey) {
        data = await searchWithTavily(rawQuery, topic, depth, cfg.tavilyKey);
      } else if (targetPortal === 'serper' && cfg.serperKey) {
        data = await searchWithSerper(rawQuery, cfg.serperKey);
      } else if (targetPortal === 'brave' && cfg.braveKey) {
        data = await searchWithBrave(rawQuery, cfg.braveKey);
      } else if (targetPortal === 'searxng' && cfg.searxngUrl) {
        data = await searchWithSearxng(rawQuery, cfg.searxngUrl);
      } else {
        data = await searchWithPublicWeb(rawQuery);
      }
      if (looksLikeMarketQuery(rawQuery)) {
        data = {
          ...data,
          results: data.results.filter((item) => !/wikipedia\.org/i.test(item.url || '')),
        };
      }
      res.json(data);
    } catch (error) {
      if (targetPortal !== 'public-web') {
        try {
          const fallback = await searchWithPublicWeb(rawQuery);
          res.json(fallback);
          return;
        } catch (fallbackErr) {
          const message =
            fallbackErr instanceof Error
              ? fallbackErr.message
              : error instanceof Error
                ? error.message
                : 'Web search failed.';
          res.status(502).json({error: message});
          return;
        }
      }
      const message = error instanceof Error ? error.message : 'Web search failed.';
      res.status(502).json({error: message});
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({error: 'API route not found.'});
  });

  if (!isProduction) {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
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
