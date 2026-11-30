/**
 * Kitta Mobile AI — Root Verification & Regression Test Suite
 * Run via: npm test (or npx tsx test.ts)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  answerKnowledgeInventoryQuestion,
  createChunksForDocument,
  searchKnowledgeIndex,
  splitIntoChunks,
  tokenizeUnicode,
} from './src/lib/knowledge.ts';
import {detectScripts, liteParseFile, normalizeUnicodeText} from './src/lib/liteparse.ts';
import {
  answerLocalTimeQuestion,
  answerSimpleMathQuestion,
  buildContextMessages,
  needsCurrentWebInfo,
  normalizeIndicDigits,
  isCorruptedLlmOutput,
  parseChatCommand,
  shouldUseWebSearch,
} from './src/lib/tools.ts';
import {
  dedupeSearchSources,
  executeWebSearch,
  normalizeUrlForDedup,
  parseBravePayload,
  parseNativeSearchJson,
  parseSearxngPayload,
  parseSerperPayload,
  parseTavilyPayload,
  resolveProviderChain,
} from './src/lib/websearch.ts';
import {DEFAULT_GEN_SETTINGS} from './src/lib/storage.ts';
import {
  getActiveEngine,
  getActiveModelId,
  loadModelById,
  scanModelPackagesFromFiles,
  streamLocalCompletion,
  unloadModel,
} from './src/lib/webllm.ts';

interface TestCase {
  name: string;
  run: () => void | Promise<void>;
}

const tests: TestCase[] = [];

function test(name: string, run: () => void | Promise<void>) {
  tests.push({name, run});
}

// 1. Secret Hygiene & Security Tests
test('Security: no secrets or API keys committed in repository files', () => {
  const secretPatterns = [
    /tvly-[A-Za-z0-9_-]{16,}/,
    /AIza[0-9A-Za-z\-_]{35}/,
    /sk-[A-Za-z0-9]{20,}/,
  ];
  const scanFiles = [
    '.env.example',
    'server.ts',
    'capacitor.config.ts',
    'src/App.tsx',
    'src/lib/storage.ts',
    'src/lib/webllm.ts',
    'src/components/SetupView.tsx',
  ];
  for (const rel of scanFiles) {
    const content = fs.readFileSync(path.resolve(rel), 'utf8');
    for (const rx of secretPatterns) {
      assert.equal(rx.test(content), false, `Potential secret matched ${rx} in ${rel}`);
    }
  }
  const gitignore = fs.readFileSync(path.resolve('.gitignore'), 'utf8');
  assert.ok(gitignore.includes('.env*'), '.gitignore must ignore .env*');
  assert.ok(gitignore.includes('*.keystore'), '.gitignore must ignore Android keystores');
});

// 2. PWA & Mobile Asset Tests
test('PWA: required Android & iOS icon assets and Capacitor config exist', () => {
  const required = [
    'public/icon.svg',
    'public/apple-touch-icon.png',
    'public/pwa-192x192.png',
    'public/pwa-512x512.png',
    'public/pwa-maskable-512x512.png',
    'capacitor.config.ts',
    'MOBILE_BUILD.md',
  ];
  for (const file of required) {
    assert.ok(fs.existsSync(path.resolve(file)), `Missing required asset: ${file}`);
    assert.ok(fs.statSync(path.resolve(file)).size > 100, `Asset is unexpectedly empty: ${file}`);
  }
  // Verify PNG magic signature on iOS and Android PNG icons
  const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  for (const png of [
    'public/apple-touch-icon.png',
    'public/pwa-192x192.png',
    'public/pwa-512x512.png',
    'public/pwa-maskable-512x512.png',
  ]) {
    const header = fs.readFileSync(path.resolve(png)).subarray(0, 8);
    assert.ok(header.equals(pngSig), `${png} is not a valid PNG binary`);
  }
});

// 3. Math & Input Validation Tests (English, Kannada, Devanagari, Invalid Inputs)
test('Tools: evaluates English, Kannada (೦-೯), and Devanagari (०-९) math accurately', () => {
  assert.equal(normalizeIndicDigits('೨೫೦ + ೭೫'), '250 + 75');
  assert.equal(normalizeIndicDigits('२५० * १८'), '250 * 18');

  assert.match(answerSimpleMathQuestion('(1480 * 1.18) + (2400 * 15%)') || '', /\*\*2,106\.4\*\*|2106\.4/);
  assert.match(answerSimpleMathQuestion('೨೫೦ * ೧೨') || '', /3,000/);
  assert.match(answerSimpleMathQuestion('(२५० * १८) + १५%') || '', /4500\.15|4,500\.15/);
});

test('Tools: safely rejects invalid math inputs and division by zero', () => {
  assert.match(answerSimpleMathQuestion('10 / 0') || '', /division by zero/i);
  assert.equal(answerSimpleMathQuestion('alert(1) + 2'), null);
  assert.equal(answerSimpleMathQuestion('((1 + 2'), null);
  assert.equal(answerSimpleMathQuestion('hello world'), null);
});

// 4. Localized Time, Command Parsing, and Web Freshness Tests
test('Tools: detects English, Kannada, and Devanagari time/date queries and commands', () => {
  assert.ok(answerLocalTimeQuestion('What is the current time?'));
  assert.match(answerLocalTimeQuestion('ಈಗ ಸಮಯ ಎಷ್ಟು?') || '', /ಈಗಿನ ಸಮಯ/);
  assert.match(answerLocalTimeQuestion('अभी क्या समय है?') || '', /अभी समय है/);

  assert.deepEqual(parseChatCommand('/web Karnataka history'), {
    forceMode: 'web',
    cleanText: 'Karnataka history',
  });
  assert.deepEqual(parseChatCommand('/local summarize notes'), {
    forceMode: 'local',
    cleanText: 'summarize notes',
  });

  assert.equal(needsCurrentWebInfo('ಇಂದಿನ ಹವಾಮಾನ ಹೇಗಿದೆ?'), true);
  assert.equal(needsCurrentWebInfo('आज के ताज़ा समाचार क्या हैं?'), true);
  assert.equal(needsCurrentWebInfo('Explain binary search trees'), false);
});

// 5. Context Window & Gemma Role-Merging Regression Tests
test('Context: enforces alternating turns and merges system prompt for Gemma models', () => {
  const history = [
    {id: '1', role: 'assistant' as const, content: 'stray leading assistant', createdAt: ''},
    {id: '2', role: 'user' as const, content: 'First question', createdAt: ''},
    {id: '3', role: 'assistant' as const, content: 'First answer', createdAt: ''},
    {id: '4', role: 'user' as const, content: 'Dangling unanswered user turn', createdAt: ''},
  ];

  const gemmaMsgs = buildContextMessages({
    history,
    userText: 'Follow-up question',
    systemPrompt: 'SYSTEM_RULE',
    memoryNotes: 'USER_MEM',
    genSettings: DEFAULT_GEN_SETTINGS,
    modelId: 'gemma-2-2b-it-q4f16_1-MLC',
  });
  assert.equal(gemmaMsgs[0].role, 'user', 'Gemma must not receive a system role message');
  assert.ok(gemmaMsgs[0].content.includes('SYSTEM_RULE'));
  assert.ok(gemmaMsgs[0].content.includes('USER_MEM'));
  assert.equal(gemmaMsgs[gemmaMsgs.length - 1].content, 'Follow-up question');

  const qwenMsgs = buildContextMessages({
    history,
    userText: 'Follow-up question',
    systemPrompt: 'SYSTEM_RULE',
    memoryNotes: '',
    genSettings: DEFAULT_GEN_SETTINGS,
    modelId: 'Qwen2.5-3B-Instruct-q4f16_1-MLC',
  });
  assert.equal(qwenMsgs[0].role, 'system');
  assert.equal(qwenMsgs[1].role, 'user');
  assert.equal(qwenMsgs[2].role, 'assistant');
  assert.equal(qwenMsgs[3].role, 'user');
});

// 6. LiteParse & Indic Unicode Knowledge Retrieval Tests
test('LiteParse: preserves Kannada and Devanagari Unicode NFC across HTML and text files', async () => {
  const kannadaHtml = new File(
    ['<html><body><h1>ಕನ್ನಡ ಸಾಹಿತ್ಯ</h1><p>ಬೆಂಗಳೂರು ತಂತ್ರಜ್ಞಾನ ಕೇಂದ್ರವಾಗಿದೆ.</p></body></html>'],
    'kannada.html',
    {type: 'text/html'},
  );
  const parsedKn = await liteParseFile(kannadaHtml);
  assert.ok(parsedKn.text.includes('ಕನ್ನಡ ಸಾಹಿತ್ಯ'));
  assert.ok(parsedKn.text.includes('ಬೆಂಗಳೂರು'));
  assert.ok(parsedKn.scripts.includes('Kannada'));

  const devanagariTxt = new File(
    ['देवनागरी लिपि भारत की प्रमुख लिपियों में से एक है।\nहिन्दी और संस्कृत इसमें लिखी जाती हैं।'],
    'hindi.txt',
    {type: 'text/plain'},
  );
  const parsedHi = await liteParseFile(devanagariTxt);
  assert.ok(parsedHi.text.includes('देवनागरी लिपि'));
  assert.ok(parsedHi.scripts.includes('Devanagari'));
  assert.deepEqual(detectScripts('Hello ಕನ್ನಡ नमस्ते'), ['Kannada', 'Devanagari', 'Latin', 'Multilingual']);
  assert.equal(normalizeUnicodeText('\uFEFFಕನ್ನಡ\r\nहिन्दी'), 'ಕನ್ನಡ\nहिन्दी');
});

test('Knowledge BM25: retrieves Kannada, Devanagari, and English chunks accurately', () => {
  const tokensKn = tokenizeUnicode('ಕರ್ನಾಟಕದ ಬೆಂಗಳೂರು ನಗರ');
  assert.ok(tokensKn.includes('ಕರ್ನಾಟಕದ'));
  assert.ok(tokensKn.includes('ಬೆಂಗಳೂರು'));

  const tokensHi = tokenizeUnicode('भारत का संविधान और लोकतंत्र');
  assert.ok(tokensHi.includes('संविधान'));
  assert.ok(tokensHi.includes('लोकतंत्र'));

  const chunks = [
    ...createChunksForDocument(
      'docs/karnataka.md',
      'ಕರ್ನಾಟಕವು ದಕ್ಷಿಣ ಭಾರತದ ಪ್ರಮುಖ ರಾಜ್ಯ. ಬೆಂಗಳೂರು ಇದರ ರಾಜಧಾನಿ ಮತ್ತು ತಂತ್ರಜ್ಞಾನ ಕೇಂದ್ರವಾಗಿದೆ.',
    ),
    ...createChunksForDocument(
      'docs/constitution.md',
      'भारत का संविधान विश्व का सबसे बड़ा लिखित संविधान है। यह लोकतंत्र और न्याय की रक्षा करता है।',
    ),
    ...createChunksForDocument(
      'docs/webgpu.md',
      'WebGPU enables hardware-accelerated local LLM inference directly inside mobile Chromium and Safari browsers.',
    ),
  ];

  const knHits = searchKnowledgeIndex(chunks, 'ಬೆಂಗಳೂರು ರಾಜಧಾನಿ', 3);
  assert.equal(knHits[0]?.source, 'docs/karnataka.md');

  const hiHits = searchKnowledgeIndex(chunks, 'लिखित संविधान', 3);
  assert.equal(hiHits[0]?.source, 'docs/constitution.md');

  const enHits = searchKnowledgeIndex(chunks, 'WebGPU local LLM', 3);
  assert.equal(enHits[0]?.source, 'docs/webgpu.md');
});

// 7. Live Server API Validation Tests (if server running on port 3000)
test('API: validates /api/health and /api/web-search error & Indic routing when server is up', async () => {
  try {
    const healthRes = await fetch('http://127.0.0.1:3000/api/health', {
      signal: AbortSignal.timeout(3000),
    });
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as {status: string; webSearchProvider: string};
    assert.equal(health.status, 'ok');

    // Invalid empty query -> 400 validation
    const invalidRes = await fetch('http://127.0.0.1:3000/api/web-search', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({query: '   '}),
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(invalidRes.status, 400, 'Empty search query must return HTTP 400');

    // Valid Kannada query -> 200
    const knRes = await fetch('http://127.0.0.1:3000/api/web-search', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({query: 'ಬೆಂಗಳೂರು'}),
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(knRes.status, 200);
    const knData = (await knRes.json()) as {results: Array<{title: string; url: string}>};
    assert.ok(Array.isArray(knData.results), 'Results must be an array');
  } catch (err) {
    const code = (err as {cause?: {code?: string}})?.cause?.code;
    if (code === 'ECONNREFUSED') {
      console.log('  (Live server not listening on :3000 during offline test run; skipped HTTP assertions)');
      return;
    }
    throw err;
  }
});

// 8a. Multi-provider web search: parsers, dedup, fallback, OFF enforcement
function mockFetchJson(handler: (url: string) => {status?: number; body: unknown}) {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const {status = 200, body} = handler(url);
    return new Response(JSON.stringify(body), {
      status,
      headers: {'Content-Type': 'application/json'},
    });
  }) as typeof fetch;
  return {calls, restore: () => { globalThis.fetch = original; }};
}

test('WebSearch: parses Tavily, Serper, Brave, and SearXNG payloads', () => {
  const tavily = parseTavilyPayload({
    answer: 'Tavily answer',
    results: [{title: 'T', url: 'https://a.com', content: 'c', published_date: '2024-01-01'}],
  });
  assert.equal(tavily.answer, 'Tavily answer');
  assert.equal(tavily.results[0].url, 'https://a.com');
  assert.equal(tavily.results[0].publishedAt, '2024-01-01');
  assert.equal(tavily.results[0].provider, 'tavily');

  const serper = parseSerperPayload({
    answerBox: {answer: 'Serper answer'},
    organic: [{title: 'O', link: 'https://o.com', snippet: 'osnip', date: 'Jan 1'}],
    news: [{title: 'N', link: 'https://n.com', snippet: 'nsnip'}],
  });
  assert.equal(serper.answer, 'Serper answer');
  assert.equal(serper.results.length, 2);
  assert.equal(serper.results[1].publishedAt, undefined);

  const brave = parseBravePayload({
    web: {results: [{title: 'B', url: 'https://b.com', description: 'bsnip', page_age: '2d'}]},
  });
  assert.equal(brave.results[0].content, 'bsnip');
  assert.equal(brave.results[0].publishedAt, '2d');

  const searx = parseSearxngPayload({
    answers: [{answer: 'SearX answer'}],
    results: [{title: 'X', url: 'https://x.com', content: 'xsnip', publishedDate: '2024', engine: 'google'}],
  });
  assert.equal(searx.answer, 'SearX answer');
  assert.equal(searx.results[0].provider, 'searxng:google');

  // Malformed payloads must throw, not silently succeed.
  assert.throws(() => parseTavilyPayload({foo: 1}), /missing results/);
  assert.throws(() => parseBravePayload({web: {}}), /missing web\.results/);
  assert.throws(() => parseSearxngPayload(null), /missing results/);
  assert.throws(() => parseSerperPayload('nope'), /not an object/);
});

test('WebSearch: deduplicates URLs and drops non-HTTP(S) results', () => {
  const sources = [
    {title: 'A', url: 'https://Example.com/x?utm_source=t#frag', content: ''},
    {title: 'B', url: 'https://example.com/x', content: ''}, // dup after normalization
    {title: 'C', url: 'javascript:alert(1)', content: ''},
    {title: 'D', url: 'https://b.com/', content: ''},
    {title: 'E', url: 'notaurl', content: ''},
  ];
  const out = dedupeSearchSources(sources, 6);
  assert.equal(out.length, 2);
  assert.equal(normalizeUrlForDedup('HTTPS://Ex.COM/a/?utm_medium=x'), 'https://ex.com/a');
});

test('WebSearch: fallback order — first working provider wins, no duplicate searches', async () => {
  const mock = mockFetchJson((url) => {
    if (url.includes('tavily')) return {status: 401, body: {error: 'bad key'}};
    if (url.includes('serper')) {
      return {
        body: {
          answerBox: {answer: 'Serper answer'},
          organic: [{title: 'S', link: 'https://s.com', snippet: 'snip'}],
        },
      };
    }
    return {body: {}};
  });
  try {
    const out = await executeWebSearch('test query', 'general', 'advanced', {
      providers: {tavily: {apiKey: 'tvly-x'}, serper: {apiKey: 'serper-x'}},
      env: {},
      maxResults: 4,
    });
    assert.equal(out.provider, 'serper');
    assert.equal(out.answer, 'Serper answer');
    assert.equal(out.results[0].url, 'https://s.com');
    assert.ok(mock.calls.some((u) => u.includes('tavily')), 'tavily must be tried first');
    assert.ok(!mock.calls.some((u) => u.includes('brave')), 'must stop after first success');
  } finally {
    mock.restore();
  }
});

test('WebSearch: malformed provider payload triggers fallback to next provider', async () => {
  const mock = mockFetchJson((url) => {
    if (url.includes('tavily')) return {body: {unexpected: true}}; // valid JSON, invalid shape
    if (url.includes('serper')) {
      return {body: {organic: [{title: 'S', link: 'https://s.com', snippet: 'snip'}]}};
    }
    return {body: {}};
  });
  try {
    const out = await executeWebSearch('q', 'general', 'basic', {
      providers: {tavily: {apiKey: 'k'}, serper: {apiKey: 'k'}},
      env: {},
    });
    assert.equal(out.provider, 'serper');
    assert.equal(out.results.length, 1);
  } finally {
    mock.restore();
  }
});

test('WebSearch: provider failures propagate sanitized errors without leaking API keys', async () => {
  const mock = mockFetchJson(() => ({status: 500, body: {error: 'boom'}}));
  const secret = 'tvly-SUPERSECRET123';
  try {
    await assert.rejects(
      executeWebSearch('q', 'general', 'advanced', {
        providers: {tavily: {apiKey: secret}},
        env: {},
      }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.ok(!err.message.includes(secret), 'error must not contain the API key');
        return true;
      },
    );
  } finally {
    mock.restore();
  }
});

test('WebSearch: pinned unconfigured provider and empty chain are rejected clearly', () => {
  assert.throws(
    () => resolveProviderChain({provider: 'brave', providers: {}, env: {}}),
    /not configured or is disabled/,
  );
  assert.throws(
    () =>
      resolveProviderChain({
        providers: {tavily: {enabled: false}, publicWeb: {enabled: false}},
        env: {},
      }),
    /No web search provider/,
  );
  // public-web is always configured — chain never empty by default
  const chain = resolveProviderChain({providers: {}, env: {}});
  assert.deepEqual(chain.chain, ['public-web']);
});

test('WebSearch: master OFF blocks every entry point at the execution layer', () => {
  // /web force-mode cannot bypass OFF
  assert.equal(shouldUseWebSearch({forceMode: 'web', webEnabled: false, query: 'anything'}), false);
  // freshness auto-detect cannot bypass OFF
  assert.equal(
    shouldUseWebSearch({forceMode: null, webEnabled: false, query: 'latest news today'}),
    false,
  );
  // OFF still allows plain local chat
  assert.equal(shouldUseWebSearch({forceMode: null, webEnabled: false, query: 'hi'}), false);
  // ON behavior: every substantive query uses live search (no keyword gate);
  // trivial input and /local stay local.
  assert.equal(shouldUseWebSearch({forceMode: 'web', webEnabled: true, query: 'x'}), true);
  assert.equal(shouldUseWebSearch({forceMode: 'local', webEnabled: true, query: 'latest news'}), false);
  assert.equal(
    shouldUseWebSearch({forceMode: null, webEnabled: true, query: 'Explain binary trees'}),
    true,
    'Web Search ON must search substantive queries, not just freshness keywords',
  );
  assert.equal(
    shouldUseWebSearch({forceMode: null, webEnabled: true, query: 'hi'}),
    false,
    'trivial input stays local',
  );
  assert.equal(
    shouldUseWebSearch({forceMode: null, webEnabled: true, query: 'latest news today'}),
    true,
  );
});

test('WebSearch: native Android bridge payload is validated; errors propagate', () => {
  const ok = parseNativeSearchJson(
    JSON.stringify({
      provider: 'native-public-web',
      answer: 'Native answer',
      results: [
        {title: 'Good', url: 'https://x.com', snippet: 'snip'},
        {title: 'Bad', url: 'javascript:alert(1)', snippet: 'x'},
        {title: 'Dup', url: 'HTTPS://X.com/', snippet: 'x'},
      ],
    }),
  );
  assert.equal(ok.answer, 'Native answer');
  assert.equal(ok.results.length, 1, 'non-http(s) and duplicate URLs must be filtered');

  assert.throws(() => parseNativeSearchJson('not json at all'), /malformed JSON/);
  assert.throws(
    () => parseNativeSearchJson(JSON.stringify({error: 'HTTP 503 from upstream'})),
    /HTTP 503/,
  );
  assert.throws(() => parseNativeSearchJson(JSON.stringify([1, 2])), /invalid payload/);
});

test('WebSearch: empty results fall through and context limits are respected', async () => {
  const mock = mockFetchJson((url) => {
    if (url.includes('tavily')) return {body: {answer: '', results: []}}; // empty → next provider
    if (url.includes('serper')) {
      return {
        body: {
          organic: Array.from({length: 10}, (_, i) => ({
            title: `R${i}`,
            link: `https://r${i}.com`,
            snippet: 's',
          })),
        },
      };
    }
    return {body: {}};
  });
  try {
    const out = await executeWebSearch('q', 'general', 'advanced', {
      providers: {tavily: {apiKey: 'k'}, serper: {apiKey: 'k'}},
      env: {},
      maxResults: 3,
    });
    assert.equal(out.provider, 'serper');
    assert.ok(out.results.length <= 3, 'results must respect maxResults context limit');
  } finally {
    mock.restore();
  }
});

// 8b. Model lifecycle regression (FIX-09): a failed load must not leave stale
// engine/model state behind. Runs without WebGPU — the load is expected to
// fail fast with a stage-tagged error and fully clean up.
test('Model lifecycle: failed load leaves no partial engine state', async () => {
  await unloadModel();
  assert.equal(getActiveEngine(), null);
  assert.equal(getActiveModelId(), null);

  await assert.rejects(
    () =>
      loadModelById('Qwen2.5-3B-Instruct-q4f16_1-MLC', 2048, () => {}),
    /\[init:/,
    'Model load failure must be tagged with its initialization stage',
  );
  assert.equal(getActiveEngine(), null, 'engine must stay cleared after failed load');
  assert.equal(getActiveModelId(), null, 'active model id must stay cleared after failed load');

  await unloadModel(); // idempotent — must not throw
  await assert.rejects(
    () =>
      streamLocalCompletion({
        messages: [{role: 'user', content: 'hi'}],
        genSettings: DEFAULT_GEN_SETTINGS,
        signal: new AbortController().signal,
        onDelta: () => {},
      }),
    /No local model loaded/,
  );
});

// 9. Root Android APK & Rebranding Regression Tests
test('Android APK: ready-to-use signed kitta-mobile-ai.apk exists at project root with valid structure', async () => {
  const apkPath = path.resolve('kitta-mobile-ai.apk');
  assert.ok(fs.existsSync(apkPath), 'kitta-mobile-ai.apk must exist at the project root');
  const buf = fs.readFileSync(apkPath);
  assert.ok(buf.length > 100_000, `APK size unexpectedly small (${buf.length} bytes)`);

  // Verify ZIP magic bytes (PK\x03\x04)
  assert.equal(buf[0], 0x50);
  assert.equal(buf[1], 0x4b);
  assert.equal(buf[2], 0x03);
  assert.equal(buf[3], 0x04);

  // Verify required compiled Android entries & APK Signing Block v2/v3 marker ("APK Sig Block 42")
  const rawLatin1 = buf.toString('latin1');
  for (const requiredEntry of [
    'AndroidManifest.xml',
    'classes.dex',
    'resources.arsc',
    'assets/www/index.html',
    'res/mipmap-xxxhdpi-v4/ic_launcher.png',
    'APK Sig Block 42',
  ]) {
    assert.ok(
      rawLatin1.includes(requiredEntry),
      `APK is missing required entry or signature marker: ${requiredEntry}`,
    );
  }
});

test('Branding & Mobile UX: uses Kitta everywhere, removes redundant mobile top bar, and enforces folder-only picker', () => {
  const filesToCheckClean = [
    'index.html',
    'metadata.json',
    'package.json',
    'server.ts',
    'capacitor.config.ts',
    'README.md',
    'MOBILE_BUILD.md',
    'SECURITY.md',
    'src/App.tsx',
    'src/lib/storage.ts',
    'src/lib/webllm.ts',
    'src/hooks/usePWAInstall.ts',
    'src/components/PWAInstallButton.tsx',
    'src/components/FilesView.tsx',
    'src/components/ModelsView.tsx',
    'src/components/KnowledgeView.tsx',
    'src/components/SetupView.tsx',
    'android-src/AndroidManifest.xml',
    'android-src/src/ai/kitta/mobile/MainActivity.java',
  ];

  for (const rel of filesToCheckClean) {
    const content = fs.readFileSync(path.resolve(rel), 'utf8');
    assert.equal(
      /\bkama\b/i.test(content),
      false,
      `Found stale KAMA reference in ${rel}`,
    );
  }

  const appTsx = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  assert.equal(
    appTsx.includes('<PWAInstallButton compact'),
    false,
    'Mobile top bar with compact install button must be removed from App.tsx',
  );
  assert.ok(
    appTsx.includes('__kittaOnFolderPicked'),
    'App.tsx must handle native Android folder-only callbacks',
  );

  const knowledgeView = fs.readFileSync(path.resolve('src/components/KnowledgeView.tsx'), 'utf8');
  assert.equal(
    knowledgeView.includes('webkitdirectory'),
    false,
    'KnowledgeView must use onAddFolder rather than webkitdirectory input fallback',
  );

  const mainActivity = fs.readFileSync(
    path.resolve('android-src/src/ai/kitta/mobile/MainActivity.java'),
    'utf8',
  );
  assert.ok(
    mainActivity.includes('ACTION_OPEN_DOCUMENT_TREE'),
    'MainActivity.java must use ACTION_OPEN_DOCUMENT_TREE for folder-only picking',
  );
  assert.ok(
    mainActivity.includes('kitta.local'),
    'MainActivity.java must host bundle on https://kitta.local/',
  );
});

// 10. IMP-02: deterministic Knowledge Base inventory listing
test('Knowledge: inventory questions return exact document list without LLM', () => {
  const chunks = [
    ...createChunksForDocument('docs/report.pdf', 'Annual report content about revenue.'),
    ...createChunksForDocument('docs/report.pdf', 'Second chunk of the same report.'),
    ...createChunksForDocument('notes/meeting.md', 'Meeting notes discussing roadmap.'),
  ];
  const answer = answerKnowledgeInventoryQuestion('List all items from knowledge base', chunks);
  assert.ok(answer, 'inventory query must be intercepted');
  assert.ok(answer.includes('docs/report.pdf'), 'must list real source 1');
  assert.ok(answer.includes('notes/meeting.md'), 'must list real source 2');
  assert.ok(answer.includes('2 documents'), 'must report document count');
  assert.ok(!answer.includes('document1.pdf'), 'must never fabricate filenames');

  // Empty index → explicit empty state, not hallucination.
  const empty = answerKnowledgeInventoryQuestion('what files are indexed?', []);
  assert.ok(empty && /empty/i.test(empty));

  // Non-inventory queries pass through to normal RAG.
  assert.equal(
    answerKnowledgeInventoryQuestion('What is the revenue trend?', chunks),
    null,
  );
});

// 11. IMP-06: single-script repetition loop detection
test('Tools: corrupted-output detector catches single-char and phrase loops', () => {
  // Normal output is not flagged.
  assert.equal(isCorruptedLlmOutput('The capital of France is Paris. It has been that way for centuries.'), false);
  // Same character repeated 15+ times.
  assert.equal(isCorruptedLlmOutput(`Here is text ${'a'.repeat(20)} more text after`), true);
  // Kannada single-char loop.
  assert.equal(isCorruptedLlmOutput(`Kannada answer ${'ಕ'.repeat(18)} trailing words here`), true);
  // Short phrase repeated 4+ times consecutively.
  assert.equal(
    isCorruptedLlmOutput('The answer is simple. The answer is simple. The answer is simple. The answer is simple. Done.'),
    true,
  );
  // Short benign text below the length floor is not flagged.
  assert.equal(isCorruptedLlmOutput('ok ok ok ok'), false);
});

// 12. IMP-09: LiteParse PPTX ordering, DOCX tables, UTF-16BE PDF decoding
/** Builds a minimal ZIP archive with stored (uncompressed) entries. */
function makeStoredZip(entries: Record<string, string>): ArrayBuffer {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const nameBytes = encoder.encode(name);
    const data = encoder.encode(content);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(8, 0, true); // stored
    local.setUint32(18, data.length, true); // compressed size
    local.setUint32(22, data.length, true); // uncompressed size
    local.setUint16(26, nameBytes.length, true);
    const localPart = new Uint8Array(30 + nameBytes.length + data.length);
    localPart.set(new Uint8Array(local.buffer), 0);
    localPart.set(nameBytes, 30);
    localPart.set(data, 30 + nameBytes.length);
    locals.push(localPart);

    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    central.setUint16(6, 20, true);
    central.setUint16(10, 0, true); // stored
    central.setUint32(20, data.length, true);
    central.setUint32(24, data.length, true);
    central.setUint16(28, nameBytes.length, true);
    central.setUint32(42, offset, true);
    const centralPart = new Uint8Array(46 + nameBytes.length);
    centralPart.set(new Uint8Array(central.buffer), 0);
    centralPart.set(nameBytes, 46);
    centrals.push(centralPart);
    offset += localPart.length;
  }
  const cdSize = centrals.reduce((n, c) => n + c.length, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, Object.keys(entries).length, true);
  eocd.setUint16(10, Object.keys(entries).length, true);
  eocd.setUint32(12, cdSize, true);
  eocd.setUint32(16, offset, true);
  const total = offset + cdSize + 22;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of [...locals, ...centrals]) {
    out.set(part, pos);
    pos += part.length;
  }
  out.set(new Uint8Array(eocd.buffer), pos);
  return out.buffer;
}

test('LiteParse: PPTX extracts slides in numeric order with speaker notes', async () => {
  const slideXml = (text: string) =>
    `<p:sld xmlns:a="http://x"><p:cSld><p:spTree><p:sp><p:txBody>` +
    `<a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
  const buf = makeStoredZip({
    'ppt/slides/slide10.xml': slideXml('Tenth slide'),
    'ppt/slides/slide2.xml': slideXml('Second slide'),
    'ppt/slides/slide1.xml': slideXml('First slide'),
    'ppt/notesSlides/notesSlide1.xml': slideXml('Presenter note one'),
  });
  const file = new File([buf], 'deck.pptx');
  const parsed = await liteParseFile(file);
  const i1 = parsed.text.indexOf('## Slide 1');
  const i2 = parsed.text.indexOf('## Slide 2');
  const i10 = parsed.text.indexOf('## Slide 10');
  assert.ok(i1 >= 0 && i2 > i1 && i10 > i2, 'slides must be ordered numerically (1, 2, 10)');
  assert.ok(parsed.text.includes('First slide'));
  assert.ok(parsed.text.includes('Notes: Presenter note one'));
});

test('LiteParse: DOCX converts tables to Markdown and appends footnotes', async () => {
  const docXml =
    '<w:document xmlns:w="w"><w:body>' +
    '<w:p><w:r><w:t>Quarterly figures</w:t></w:r></w:p>' +
    '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Metric</w:t></w:r></w:p></w:tc>' +
    '<w:tc><w:p><w:r><w:t>Value</w:t></w:r></w:p></w:tc></w:tr>' +
    '<w:tr><w:tc><w:p><w:r><w:t>Revenue</w:t></w:r></w:p></w:tc>' +
    '<w:tc><w:p><w:r><w:t>4200</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
    '</w:body></w:document>';
  const notesXml =
    '<w:footnotes xmlns:w="w"><w:footnote><w:p><w:r><w:t>Source: finance team</w:t></w:r></w:p></w:footnote></w:footnotes>';
  const buf = makeStoredZip({
    'word/document.xml': docXml,
    'word/footnotes.xml': notesXml,
  });
  const file = new File([buf], 'report.docx');
  const parsed = await liteParseFile(file);
  assert.ok(parsed.text.includes('Quarterly figures'));
  assert.ok(/\| Metric \| Value \|/.test(parsed.text), 'table header must be a Markdown pipe row');
  assert.ok(/\| Revenue \| 4200 \|/.test(parsed.text), 'table body must be a Markdown pipe row');
  assert.ok(parsed.text.includes('## Footnotes'), 'footnotes section must be appended');
  assert.ok(parsed.text.includes('Source: finance team'));
});

test('LiteParse: PDF offline path decodes UTF-16BE hex and respects Td newlines', async () => {
  // Minimal fake PDF: a single stream with literal + hex text ops. The pdf.js
  // dynamic import fails offline, so the LiteParse fallback must handle it.
  const streamBody =
    'BT /F1 12 Tf 72 720 Td (First line) Tj 0 -14 Td <FEFF005300650063006F006E00640020006C0069006E0065> Tj ET';
  const pdf =
    '%PDF-1.4\n1 0 obj<</Length ' + streamBody.length + '>>stream\n' +
    streamBody + '\nendstream\nendobj\n%%EOF';
  const file = new File([pdf], 'sample.pdf', {type: 'application/pdf'});
  const parsed = await liteParseFile(file);
  assert.ok(parsed.text.includes('First line'), 'literal Tj text must be extracted');
  assert.ok(parsed.text.includes('Second line'), 'UTF-16BE hex string must be decoded');
});

// 13. IMP-08: NFC normalization and Indic-safe chunk boundaries
test('Knowledge: NFC normalization and chunk boundaries never split Indic clusters', () => {
  // Decomposed Kannada (ka + virama + ssa) must normalize to composed NFC.
  const decomposed = 'ಕ' + '್' + 'ಷ';
  // NFC must be stable/idempotent for Indic conjuncts (no precomposed form).
  const composed = decomposed.normalize('NFC');
  assert.equal(normalizeUnicodeText(decomposed), composed);
  assert.equal(normalizeUnicodeText(composed), composed, 'NFC normalization must be idempotent');
  // A sequence that does have a precomposed form must collapse to one code point.
  assert.equal(normalizeUnicodeText('Café'), 'Café');

  // A long Kannada document must chunk without splitting a base+virama pair.
  const cluster = 'ಕ' + '್' + 'ಷ'; // ka + virama + ssa
  const doc = (cluster + ' ').repeat(1200); // ~4800 chars > 1600 chunk size
  const chunks = splitIntoChunks(doc, 1600, 200);
  assert.ok(chunks.length > 1, 'document must produce multiple chunks');
  for (const c of chunks) {
    // No chunk may begin or end with a dangling virama (U+0CCD).
    assert.ok(!c.startsWith('್'), 'chunk must not start mid-cluster');
    assert.ok(!c.endsWith('್'), 'chunk must not end mid-cluster');
  }
  // Devanagari cluster boundary safety.
  const dvCluster = 'क' + '्' + 'ष';
  const dvDoc = (dvCluster + ' ').repeat(1200);
  for (const c of splitIntoChunks(dvDoc, 1600, 200)) {
    assert.ok(!c.startsWith('्'), 'Devanagari chunk must not start mid-cluster');
    assert.ok(!c.endsWith('्'), 'Devanagari chunk must not end mid-cluster');
  }
});

// 14. IMP-04: workspace models/ discovery from a flat SAF file list
test('Workspace: scanModelPackagesFromFiles discovers models/<sub>/ packages', () => {
  const files = [
    {path: 'models/qwen-3b/kitta-model.json', name: 'kitta-model.json', content: '{"model_id":"Qwen3B","source":"local"}', size: 1, updatedAt: '', origin: 'fs-handle' as const},
    {path: 'models/qwen-3b/model.onnx', name: 'model.onnx', content: '', size: 1, updatedAt: '', origin: 'fs-handle' as const, lazy: true},
    {path: 'models/llama-1b/weights.bin', name: 'weights.bin', content: '', size: 1, updatedAt: '', origin: 'fs-handle' as const, lazy: true},
    {path: 'models/junk/readme.txt', name: 'readme.txt', content: 'notes', size: 1, updatedAt: '', origin: 'fs-handle' as const},
    {path: 'docs/readme.md', name: 'readme.md', content: 'hi', size: 2, updatedAt: '', origin: 'fs-handle' as const},
  ];
  const pkgs = scanModelPackagesFromFiles(files);
  assert.equal(pkgs.length, 3, 'must find all models/ subfolders');
  const qwen = pkgs.find((p) => p.folderName === 'qwen-3b');
  assert.equal(qwen?.modelId, 'Qwen3B');
  const llama = pkgs.find((p) => p.folderName === 'llama-1b');
  assert.equal(llama?.modelId, undefined, 'lazy folder without manifest reports folder only');
  assert.equal(llama?.fileCount, 1);
  assert.equal(llama?.error, undefined, 'weight files make it a valid model candidate');
  const junk = pkgs.find((p) => p.folderName === 'junk');
  assert.ok(junk?.error, 'folder with no manifest or weights must be marked incomplete');
  assert.ok(/incomplete/i.test(junk?.error || ''), 'error must explain the folder is incomplete');
});


// 15. R2/R3/R5 regression checks: native modelFolders, filtered KB inventory, and multi-script FP16 guard
test('R2/R3/R5 regression checks: modelFolders, filtered KB inventory, and multi-script guard', () => {
  const nativePkgs = scanModelPackagesFromFiles(
    [],
    [
      {folderName: 'Llama-3.2-1B-Instruct-q4f16_1-MLC', weightCount: 22, hasMlcConfig: true, files: ['mlc-chat-config.json']},
      {folderName: 'gemma-gguf', weightCount: 1, ggufFiles: ['gemma-2-2b.Q4_K_M.gguf'], files: ['gemma-2-2b.Q4_K_M.gguf']},
      {folderName: 'configs', weightCount: 0, files: ['app_settings.json']},
    ],
  );
  assert.equal(nativePkgs.length, 3);
  const mlcPkg = nativePkgs.find((p) => p.folderName === 'Llama-3.2-1B-Instruct-q4f16_1-MLC');
  const ggufPkg = nativePkgs.find((p) => p.folderName === 'gemma-gguf');
  const cfgPkg = nativePkgs.find((p) => p.folderName === 'configs');
  assert.equal(mlcPkg?.modelId, 'Llama-3.2-1B-Instruct-q4f16_1-MLC');
  assert.equal(mlcPkg?.error, undefined);
  assert.equal(ggufPkg?.modelId, 'gemma-2-2b.Q4_K_M.gguf');
  assert.ok(cfgPkg?.error);

  const chunks = [
    {id: '1', source: 'Data/notes.txt', page: 1, text: 'hello', length: 5, indexedAt: ''},
    {id: '2', source: 'README.md', page: 1, text: 'world', length: 5, indexedAt: ''},
  ];
  const filtered = answerKnowledgeInventoryQuestion('List all .txt files from knowledge base Data', chunks) || '';
  assert.ok(filtered.includes('Data/notes.txt'));
  assert.ok(!filtered.includes('README.md'));

  assert.equal(
    isCorruptedLlmOutput('compromising????wniaddr ??Traits ??Justice?? ??'),
    true,
    'multi-script WebGPU FP16 token soup must be flagged as corrupted',
  );
});

async function main() {
  let passed = 0;
  let failed = 0;

  console.log('Running Kitta Mobile AI verification suite...\n');
  for (const tc of tests) {
    try {
      await tc.run();
      console.log(`PASS  ${tc.name}`);
      passed++;
    } catch (err) {
      console.error(`FAIL  ${tc.name}`);
      console.error('     ', err instanceof Error ? err.message : err);
      failed++;
    }
  }

  console.log(`\nResult: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main();
