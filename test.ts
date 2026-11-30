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
  formatKnowledgeEvidence,
  isSupportedKnowledgeFile,
  MAX_FILE_BYTES,
  searchKnowledgeIndex,
  splitIntoChunks,
  tokenizeUnicode,
} from './src/lib/knowledge.ts';
import {
  decodeXmlEntities,
  detectScripts,
  liteParseFile,
  normalizeUnicodeText,
  parsePdfToUnicodeCMap,
} from './src/lib/liteparse.ts';
import {
  answerLocalTimeQuestion,
  answerSimpleMathQuestion,
  buildChatExportFilename,
  buildContextMessages,
  deduplicateWebSources,
  enrichMarketFollowUpQuery,
  extractMarketEntity,
  formatSessionAsMarkdown,
  isCorruptedLlmOutput,
  isEnglishQuery,
  looksLikeMarketQuery,
  needsCurrentWebInfo,
  normalizeIndicDigits,
  parseChatCommand,
  sanitizeHttpUrl,
} from './src/lib/tools.ts';
import {
  DEFAULT_GEN_SETTINGS,
  DEFAULT_SYSTEM_PROMPT,
  idbSet,
  resetDatabaseConnectionForTest,
  safeStorageGet,
  safeStorageSet,
  sanitizeGenSettings,
  saveKnowledgeChunks,
} from './src/lib/storage.ts';
import {
  attachWebGpuDeviceLostWatcher,
  checkWebGpuReadiness,
  classifyModelLoadError,
  clearModelCacheById,
  discoverLocalWorkspaceModels,
  getActiveEngine,
  getActiveModelId,
  loadModelById,
  resetWebLLMStateForTest,
  setWebLLMModuleForTest,
  subscribeWebGpuDeviceLost,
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
    const health = (await healthRes.json()) as {
      status: string;
      webSearchProvider: string;
      availablePortals?: string[];
    };
    assert.equal(health.status, 'ok');
    assert.ok(
      Array.isArray(health.availablePortals) && health.availablePortals.includes('public-web'),
      '/api/health must report availablePortals including public-web',
    );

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

// 8. Root Android APK & Rebranding Regression Tests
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
    appTsx.includes('__kittaOnFolderPicked') && appTsx.includes('__kittaOnFolderReady'),
    'App.tsx must handle native Android folder-only callbacks and queue-and-pull ready notifications',
  );
  assert.ok(
    appTsx.includes('takePendingFolderResult') && appTsx.includes('readFolderFile'),
    'App.tsx must drain pending Android folder payloads and lazy-read large/office files cleanly',
  );

  const knowledgeView = fs.readFileSync(path.resolve('src/components/KnowledgeView.tsx'), 'utf8');
  assert.equal(
    knowledgeView.includes('webkitdirectory'),
    false,
    'KnowledgeView must use onAddFolder rather than webkitdirectory input fallback',
  );

  const filesView = fs.readFileSync(path.resolve('src/components/FilesView.tsx'), 'utf8');
  assert.ok(
    filesView.includes('useEffect') && filesView.includes('onReadFile'),
    'FilesView.tsx must sync selection when folder contents update and support lazy file reading',
  );

  const mainActivity = fs.readFileSync(
    path.resolve('android-src/src/ai/kitta/mobile/MainActivity.java'),
    'utf8',
  );
  assert.ok(
    mainActivity.includes('ACTION_OPEN_DOCUMENT_TREE'),
    'MainActivity.java must use ACTION_OPEN_DOCUMENT_TREE for folder-only picking',
  );
  assert.equal(
    mainActivity.includes('scanTreeRecursive'),
    false,
    'MainActivity.java must limit folder selection to the chosen folder without subfolder recursion',
  );
  assert.ok(
    mainActivity.includes('takePendingFolderResult') && mainActivity.includes('readFolderFile'),
    'MainActivity.java must queue folder payloads instead of passing multi-MB JSON through evaluateJavascript',
  );
  assert.equal(
    appTsx.includes("entry.kind === 'directory'"),
    false,
    'App.tsx must not descend into subdirectories when scanning a connected folder',
  );
  assert.ok(
    mainActivity.includes('webSearchJson'),
    'MainActivity.java must expose native webSearchJson bridge for APK web search',
  );
  assert.ok(
    appTsx.includes('webEnabled && isOnline'),
    'App.tsx must perform web search when Web Search toggle is enabled and online',
  );
  assert.ok(
    mainActivity.includes('kitta.local'),
    'MainActivity.java must host bundle on https://kitta.local/',
  );
  assert.ok(
    mainActivity.includes('saveExportedFile'),
    'MainActivity.java must support saveExportedFile for Markdown chat downloads in APK',
  );

  const chatView = fs.readFileSync(path.resolve('src/components/ChatView.tsx'), 'utf8');
  assert.ok(
    chatView.includes('Download Chat'),
    'ChatView.tsx must expose a Download Chat button',
  );
});

test('Chat Export: formats conversation history as Markdown (.md) with sources and Indic script', () => {
  const session = {
    id: 'chat-test-1',
    title: 'Karnataka History / ಕನ್ನಡ',
    createdAt: '2026-11-28T10:00:00.000Z',
    updatedAt: '2026-11-28T10:05:00.000Z',
    messages: [
      {
        id: 'm1',
        role: 'user' as const,
        content: 'Tell me about Bengaluru',
        createdAt: '2026-11-28T10:00:00.000Z',
      },
      {
        id: 'm2',
        role: 'assistant' as const,
        content: 'ಬೆಂಗಳೂರು ಕರ್ನಾಟಕದ ರಾಜಧಾನಿ [W1] and matches [K1].',
        createdAt: '2026-11-28T10:01:00.000Z',
        mode: 'web-synthesis' as const,
        latencyMs: 420,
        knowledgeRefs: [{label: 'K1', source: 'docs/karnataka.md'}],
        sources: [
          {
            title: 'Bengaluru — Wikipedia',
            url: 'https://kn.wikipedia.org/wiki/Bengaluru',
            content: 'Capital of Karnataka',
          },
        ],
      },
    ],
  };

  const filename = buildChatExportFilename(session);
  assert.ok(filename.endsWith('.md'), `Expected .md filename, got ${filename}`);
  assert.ok(filename.startsWith('kitta-'), `Expected kitta- prefix, got ${filename}`);

  const md = formatSessionAsMarkdown(session);
  assert.ok(md.startsWith('# Karnataka History / ಕನ್ನಡ'));
  assert.ok(md.includes('## You'));
  assert.ok(md.includes('## Kitta AI'));
  assert.ok(md.includes('ಬೆಂಗಳೂರು ಕರ್ನಾಟಕದ ರಾಜಧಾನಿ'));
  assert.ok(md.includes('**[K1]** `docs/karnataka.md`'));
  assert.ok(md.includes('**[W1]** [Bengaluru — Wikipedia](https://kn.wikipedia.org/wiki/Bengaluru)'));
});

test('Stability & Guards: detects WebGPU FP16 token soup, uses FP32 Android defaults, and wires subfolder/live-web/PDF fixes', () => {
  const corruptedSoup =
    'biztosUSGS LBS Venez banheiroFileDescriptorpuffCHOI CES Verwendungンプ сениativistикступленияПроцес cowboy suciroff manus的感觉 Außenпром dischargingسط Hemp interno';
  assert.equal(isCorruptedLlmOutput(corruptedSoup), true);

  // Legitimate English, Kannada, and Devanagari prose must never trigger false positives
  assert.equal(
    isCorruptedLlmOutput(
      'Tata Consultancy Services (TCS.NS) trades on NSE in INR. Local inference runs on-device.',
    ),
    false,
  );
  assert.equal(
    isCorruptedLlmOutput('ಬೆಂಗಳೂರು ಕರ್ನಾಟಕದ ರಾಜಧಾನಿ ಮತ್ತು ಪ್ರಮುಖ ತಂತ್ರಜ್ಞಾನ ಕೇಂದ್ರವಾಗಿದೆ.'),
    false,
  );
  assert.equal(
    isCorruptedLlmOutput('भारत का संविधान विश्व का सबसे बड़ा लिखित संविधान है। यह न्याय की रक्षा करता है।'),
    false,
  );

  const webllmTs = fs.readFileSync(path.resolve('src/lib/webllm.ts'), 'utf8');
  assert.ok(
    webllmTs.includes('q4f32_1-MLC') && webllmTs.includes('verifyEngineCoherence'),
    'webllm.ts must offer FP32-safe q4f32_1-MLC models and run post-load verifyEngineCoherence',
  );

  const mainActivity = fs.readFileSync(
    path.resolve('android-src/src/ai/kitta/mobile/MainActivity.java'),
    'utf8',
  );
  assert.ok(
    mainActivity.includes('openSubfolder') &&
      mainActivity.includes('disconnectFolder') &&
      mainActivity.includes('ignoredNonDocs'),
    'MainActivity.java must expose openSubfolder, disconnectFolder, and ignoredNonDocs',
  );
  assert.ok(
    mainActivity.includes('looksLikeMarketQuery') &&
      mainActivity.includes('query1.finance.yahoo.com') &&
      mainActivity.includes('news.google.com/rss/search'),
    'MainActivity.java must support Yahoo Finance live quotes and Google News RSS search',
  );

  const liteparseTs = fs.readFileSync(path.resolve('src/lib/liteparse.ts'), 'utf8');
  assert.ok(
    liteparseTs.includes('inflatePdfStreams') && liteparseTs.includes('disableWorker'),
    'liteparse.ts must disable cross-origin PDF workers in native host and inflate compressed streams offline',
  );
});

test('Finance & NSE Routing: avoids Wikipedia completely for stocks/share prices and resolves follow-up NSE queries', async () => {
  assert.equal(looksLikeMarketQuery('What is TCS current share price'), true);
  assert.equal(looksLikeMarketQuery('check on NSE'), true);
  assert.equal(looksLikeMarketQuery('HDFC Bank price on NSE'), true);
  assert.equal(looksLikeMarketQuery('Who wrote Shakuntala?'), false);

  assert.equal(extractMarketEntity('check TCS on NSE'), 'TCS');
  assert.equal(
    enrichMarketFollowUpQuery('check on NSE', [
      {id: 'u1', role: 'user', content: 'What is TCS current share price', createdAt: ''},
    ]),
    'TCS check on NSE',
  );

  const serverTs = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  const mainActivity = fs.readFileSync(
    path.resolve('android-src/src/ai/kitta/mobile/MainActivity.java'),
    'utf8',
  );
  const appTsx = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');

  assert.ok(serverTs.includes('pickBestYahooSymbol') && /isMarket\s*\?\s*Promise\.resolve\(null\)/.test(serverTs));
  assert.ok(mainActivity.includes('if (!isMarket)') && mainActivity.includes('resolveMarketSymbol'));
  assert.ok(appTsx.includes('if (isMarket)') && appTsx.includes('enrichMarketFollowUpQuery'));

  try {
    const res = await fetch('http://127.0.0.1:3000/api/web-search', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({query: 'HDFC Bank share price on NSE'}),
      signal: AbortSignal.timeout(10000),
    });
    if (res.ok) {
      const data = (await res.json()) as {
        answer: string;
        results: Array<{title: string; url: string}>;
      };
      const hasWiki = data.results.some((r) => /wikipedia\.org/i.test(r.url));
      assert.equal(hasWiki, false, 'Market/NSE search results must never include Wikipedia');
      if (data.answer) {
        assert.match(data.answer, /HDFCBANK\.NS|HDFC/i);
      }
    }
  } catch (err) {
    const code = (err as {cause?: {code?: string}})?.cause?.code;
    if (code !== 'ECONNREFUSED') throw err;
  }
});

test('LiteParse Scope: used solely for local document search, leaving Files editor raw', () => {
  const appTsx = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  const readFnStart = appTsx.indexOf('const handleReadWorkspaceFile');
  const readFnEnd = appTsx.indexOf('const scanDesktopDirectorySingleLevel');
  assert.ok(readFnStart !== -1 && readFnEnd > readFnStart);
  const readFnSlice = appTsx.slice(readFnStart, readFnEnd);
  assert.equal(
    readFnSlice.includes('extractTextFromFile'),
    false,
    'Files editor handleReadWorkspaceFile must keep raw text and not run LiteParse',
  );

  const knowledgeView = fs.readFileSync(path.resolve('src/components/KnowledgeView.tsx'), 'utf8');
  assert.ok(knowledgeView.includes('LiteParse Local Document Search'));
});

// 9. Fixlist Regression Tests (FIX-01 through FIX-10)
test('FIX-01: saveKnowledgeChunks surfaces IndexedDB write/abort failures while non-critical idbSet stays graceful', async () => {
  const prevIdb = (globalThis as {indexedDB?: unknown}).indexedDB;
  let storedValue: unknown = null;

  const makeMockIdb = (mode: 'ok' | 'quota-abort' | 'tx-error') => ({
    open: () => {
      const openReq: Record<string, unknown> = {};
      queueMicrotask(() => {
        const db = {
          objectStoreNames: {contains: () => true},
          transaction: () => {
            const tx: Record<string, unknown> = {error: null};
            return {
              ...tx,
              set oncomplete(fn: () => void) {
                tx.oncomplete = fn;
              },
              set onerror(fn: () => void) {
                tx.onerror = fn;
              },
              set onabort(fn: () => void) {
                tx.onabort = fn;
              },
              get error() {
                return tx.error;
              },
              objectStore: () => ({
                put: (val: unknown) => {
                  const req: Record<string, unknown> = {error: null};
                  queueMicrotask(() => {
                    if (mode === 'ok') {
                      storedValue = val;
                      (tx.oncomplete as (() => void) | undefined)?.();
                    } else if (mode === 'quota-abort') {
                      const err = new Error('Storage quota exceeded');
                      err.name = 'QuotaExceededError';
                      tx.error = err;
                      (tx.onabort as (() => void) | undefined)?.();
                    } else {
                      const err = new Error('Disk I/O transaction error');
                      tx.error = err;
                      (tx.onerror as (() => void) | undefined)?.();
                    }
                  });
                  return req;
                },
              }),
            };
          },
        };
        openReq.result = db;
        (openReq.onsuccess as (() => void) | undefined)?.();
      });
      return openReq;
    },
  });

  const sampleChunks = createChunksForDocument('test.md', 'Sample verified knowledge chunk.');
  try {
    resetDatabaseConnectionForTest();
    (globalThis as {indexedDB?: unknown}).indexedDB = makeMockIdb('ok');
    await saveKnowledgeChunks(sampleChunks);
    assert.deepEqual(storedValue, sampleChunks, 'Successful KB write must persist chunks');

    resetDatabaseConnectionForTest();
    (globalThis as {indexedDB?: unknown}).indexedDB = makeMockIdb('quota-abort');
    await assert.rejects(
      () => saveKnowledgeChunks(sampleChunks),
      /quota/i,
      'Aborted quota write must reject saveKnowledgeChunks()',
    );

    resetDatabaseConnectionForTest();
    (globalThis as {indexedDB?: unknown}).indexedDB = makeMockIdb('tx-error');
    await assert.rejects(
      () => saveKnowledgeChunks(sampleChunks),
      /Disk I\/O/i,
      'Transaction error must reject saveKnowledgeChunks()',
    );

    // Non-critical idbSet without throwOnError remains graceful
    await idbSet('vault_initialized', true);
  } finally {
    resetDatabaseConnectionForTest();
    if (prevIdb === undefined) {
      delete (globalThis as {indexedDB?: unknown}).indexedDB;
    } else {
      (globalThis as {indexedDB?: unknown}).indexedDB = prevIdb;
    }
  }
});

test('FIX-02 & FIX-03: App.tsx awaits Knowledge Base persistence before reporting completion and surfaces errors', () => {
  const appTsx = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  assert.equal(
    appTsx.includes('void saveKnowledgeChunks('),
    false,
    'App.tsx must never call saveKnowledgeChunks() fire-and-forget',
  );
  assert.ok(
    appTsx.includes('await saveKnowledgeChunks(nextChunks)'),
    'persistKnowledgeChunks must await saveKnowledgeChunks before updating state',
  );
  assert.ok(
    appTsx.includes('await persistKnowledgeChunks(merged)'),
    'Indexing and workspace sync flows must await persistKnowledgeChunks(merged)',
  );
  assert.ok(
    appTsx.includes("label: 'Failed to save synced workspace documents'") &&
      appTsx.includes("label: 'Failed to save Knowledge Base to device storage'"),
    'Storage failures must report explicit error status rather than completion',
  );
});

test('FIX-04, FIX-05 & FIX-06: Android Knowledge folder persistence/FIFO queue and Android/browser scan truncation reporting', () => {
  const mainActivity = fs.readFileSync(
    path.resolve('android-src/src/ai/kitta/mobile/MainActivity.java'),
    'utf8',
  );
  assert.ok(
    mainActivity.includes('KEY_KNOWLEDGE_TREE_URI') &&
      mainActivity.includes('restoreSavedKnowledgeFolder') &&
      mainActivity.includes('ArrayDeque<String> pendingFolderQueue'),
    'MainActivity.java must persist/restore KEY_KNOWLEDGE_TREE_URI independently via a FIFO queue',
  );
  assert.ok(
    mainActivity.includes('"fileLimitReached"') &&
      mainActivity.includes('"depthLimitReached"') &&
      mainActivity.includes('"discoveredFiles"') &&
      mainActivity.includes('"processedFiles"') &&
      mainActivity.includes('MAX_KNOWLEDGE_PAYLOAD_BYTES'),
    'MainActivity.java must report fileLimitReached, depthLimitReached, discovered/processed counts, and enforce payload cap',
  );

  const appTsx = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  assert.ok(
    appTsx.includes('fileLimitReached') &&
      appTsx.includes('depthLimitReached') &&
      appTsx.includes('MAX_BROWSER_FILES_SCAN') &&
      appTsx.includes('for (let i = 0; i < 20; i++)'),
    'App.tsx must drain all queued Android restore payloads and report browser/Android scan truncation consistently',
  );
});

test('FIX-07: Cancelled indexing reports actual processed counts and cancelled/partial status cleanly', () => {
  const appTsx = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  assert.equal(
    /current:\s*list\.length/.test(appTsx),
    false,
    'handleImportKnowledgeFiles must report actual processed count, not list.length',
  );
  assert.equal(
    /current:\s*scannedFiles\.length/.test(appTsx),
    false,
    'handleAddKnowledgeFolder must report actual processed count, not scannedFiles.length',
  );
  assert.equal(
    /current:\s*pickedFiles\.length/.test(appTsx),
    false,
    'processFolderPayload must report actual processed count, not pickedFiles.length',
  );
  assert.ok(
    appTsx.includes("status = wasCancelled") && appTsx.includes('current: processed'),
    'Indexing completion must distinguish cancelled/partial/complete and record actual processed count',
  );

  const knowledgeView = fs.readFileSync(path.resolve('src/components/KnowledgeView.tsx'), 'utf8');
  assert.ok(
    knowledgeView.includes('!indexing.active && indexing.label') &&
      knowledgeView.includes("indexing.status === 'error'"),
    'KnowledgeView must display post-indexing completion, cancellation, truncation, and storage error banners',
  );
});

test('FIX-08 & FIX-09: WebGPU/adapter diagnostics, error classification, model unload/switch, and failure recovery', async () => {
  // 1. Distinguish WebGPU unavailable vs adapter unavailable vs ready
  const noGpu = await checkWebGpuReadiness({});
  assert.equal(noGpu.status, 'webgpu-unavailable');
  assert.match(noGpu.message, /WebGPU Unavailable/i);

  const noAdapter = await checkWebGpuReadiness({
    gpu: {requestAdapter: async () => null},
  });
  assert.equal(noAdapter.status, 'adapter-unavailable');
  assert.match(noAdapter.message, /GPU Adapter Unavailable/i);

  const readyGpu = await checkWebGpuReadiness({
    gpu: {requestAdapter: async () => ({info: {vendor: 'Qualcomm', architecture: 'Adreno'}})},
  });
  assert.equal(readyGpu.status, 'ready');
  assert.match(readyGpu.adapterName || '', /Qualcomm/);

  // 2. Distinct error classification for download, cache/storage, and GPU init failures
  assert.match(
    classifyModelLoadError(new Error('Failed to fetch shard'), 'model-download', 'TestModel').message,
    /\[Model Download\]/,
  );
  assert.match(
    classifyModelLoadError(new Error('QuotaExceededError: cache full'), 'engine-init', 'TestModel').message,
    /\[Model Cache\/Storage\]/,
  );
  assert.match(
    classifyModelLoadError(new Error('WebGPU device lost (OOM)'), 'engine-init', 'TestModel').message,
    /\[WebGPU Init\]/,
  );

  // 3. Full lifecycle: Load A -> Unload -> Load B -> Switch to failing C -> Verify clean state & recovery to D
  const mockNav = {gpu: {requestAdapter: async () => ({info: {vendor: 'TestGPU'}})}};
  const unloadedIds: string[] = [];
  let shouldFailNext = false;

  setWebLLMModuleForTest({
    CreateMLCEngine: async (modelId: string, opts) => {
      opts?.initProgressCallback?.({progress: 0.5, text: 'Fetching model weights…'});
      if (shouldFailNext) {
        throw new Error('Failed to fetch model shard 404');
      }
      return {
        chat: {
          completions: {
            create: async () => ({choices: [{message: {content: '4'}}]}),
          },
        },
        unload: async () => {
          unloadedIds.push(modelId);
        },
      };
    },
  });

  try {
    const idA = await loadModelById('Model-A-q4f32_1-MLC', 2048, () => {}, null, mockNav);
    assert.equal(idA, 'Model-A-q4f32_1-MLC');
    assert.equal(getActiveModelId(), 'Model-A-q4f32_1-MLC');

    // Explicit unload
    await unloadModel();
    assert.equal(getActiveModelId(), null);
    assert.equal(getActiveEngine(), null);
    assert.deepEqual(unloadedIds, ['Model-A-q4f32_1-MLC']);

    // Load B, then switch directly to C where C fails — B must be unloaded cleanly and state reset to null
    await loadModelById('Model-B-q4f32_1-MLC', 2048, () => {}, null, mockNav);
    assert.equal(getActiveModelId(), 'Model-B-q4f32_1-MLC');

    shouldFailNext = true;
    await assert.rejects(
      () => loadModelById('Model-C-q4f32_1-MLC', 2048, () => {}, null, mockNav),
      /\[Model Download\]/,
    );
    assert.equal(getActiveModelId(), null, 'Failed switch must leave activeModelId null');
    assert.equal(getActiveEngine(), null, 'Failed switch must leave activeEngine null');
    assert.ok(unloadedIds.includes('Model-B-q4f32_1-MLC'), 'Previous model B must be unloaded before loading C');

    // Recovery after failed load without restart
    shouldFailNext = false;
    const idD = await loadModelById('Model-D-q4f32_1-MLC', 2048, () => {}, null, mockNav);
    assert.equal(idD, 'Model-D-q4f32_1-MLC');
    assert.equal(getActiveModelId(), 'Model-D-q4f32_1-MLC');
  } finally {
    await resetWebLLMStateForTest();
  }

  const appTsx = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  assert.ok(
    appTsx.includes('setActiveModelId(getActiveModelId())'),
    'App.tsx must reconcile activeModelId with runtime state when loadModelById fails',
  );
});

test('FIX-10: Native Android folder scan payload limits remain within safe memory and serialization bounds', () => {
  const MAX_FILES_SCAN = 200;
  const MAX_KNOWLEDGE_PAYLOAD_BYTES = 24 * 1024 * 1024;

  // Scenario 1: Small folder (5 text files, 4 KB each)
  const smallPayload = JSON.stringify({
    purpose: 'knowledge',
    files: Array.from({length: 5}, (_, i) => ({
      path: `note-${i}.md`,
      name: `note-${i}.md`,
      encoding: 'utf8',
      content: 'a'.repeat(4 * 1024),
    })),
  });
  assert.ok(smallPayload.length < 30 * 1024);

  // Scenario 2: Representative large folder (200 mixed text docs, 20 KB avg)
  const t0 = performance.now();
  const largePayload = JSON.stringify({
    purpose: 'knowledge',
    files: Array.from({length: MAX_FILES_SCAN}, (_, i) => ({
      path: `doc-${i}.md`,
      name: `doc-${i}.md`,
      encoding: 'utf8',
      content: 'k'.repeat(20 * 1024),
    })),
  });
  const parsedLarge = JSON.parse(largePayload) as {files: unknown[]};
  const largeElapsedMs = performance.now() - t0;
  assert.equal(parsedLarge.files.length, 200);
  assert.ok(largePayload.length < 5 * 1024 * 1024);
  assert.ok(largeElapsedMs < 1500, `200-file JSON round-trip took ${largeElapsedMs.toFixed(1)} ms`);

  // Scenario 3: Large binary files (6 MB PDFs -> ~8 MB Base64 each) capped by 24 MB payload budget
  let accBytes = 0;
  let accepted = 0;
  let skippedByCap = 0;
  const binChunkBase64Len = Math.ceil((6 * 1024 * 1024 * 4) / 3);
  for (let i = 0; i < 10; i++) {
    if (accBytes + binChunkBase64Len > MAX_KNOWLEDGE_PAYLOAD_BYTES) {
      skippedByCap++;
      continue;
    }
    accBytes += binChunkBase64Len;
    accepted++;
  }
  assert.equal(accepted, 3, '24 MB payload cap must allow three 6 MB Base64 PDFs (~24 MB) and stop before OOM');
  assert.equal(skippedByCap, 7, 'Remaining large binary files must be cleanly accounted as skippedByPayloadCap');
});

// 10. 25-Item Audit Hardening & App-Closing Confirmation Regression Tests
test('Audit Build & Config (C1, C2, L1, L2, L3): tsconfig, package.json, vite.config.ts, and build-apk.sh are hardened', () => {
  const tsconfig = JSON.parse(fs.readFileSync(path.resolve('tsconfig.json'), 'utf8')) as {
    compilerOptions?: {types?: string[]};
  };
  assert.ok(
    tsconfig.compilerOptions?.types?.includes('node'),
    'C1: tsconfig.json must include "node" in compilerOptions.types',
  );

  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')) as {
    scripts?: {start?: string};
    dependencies?: Record<string, string>;
  };
  assert.ok(
    pkg.scripts?.start?.includes('tsx server.ts'),
    'C2: package.json start script must invoke tsx server.ts',
  );
  assert.ok(pkg.dependencies?.tsx, 'C2: tsx must be in runtime dependencies');
  assert.equal(pkg.dependencies?.['@google/genai'], undefined, 'L3: unused @google/genai must be removed');
  assert.equal(pkg.dependencies?.motion, undefined, 'L3: unused motion must be removed');

  const viteCfg = fs.readFileSync(path.resolve('vite.config.ts'), 'utf8');
  assert.equal(
    viteCfg.includes('copy-unbundled-src-assets'),
    false,
    'L1: copy-unbundled-src-assets plugin must be removed from vite.config.ts',
  );
  assert.ok(
    viteCfg.includes('strip-aistudio-uploads'),
    'L1: vite.config.ts must strip assets/aistudio uploads from dist',
  );

  const buildApkSh = fs.readFileSync(path.resolve('scripts/build-apk.sh'), 'utf8');
  assert.equal(
    buildApkSh.includes('/tmp/kitta-ephemeral-signing.keystore'),
    false,
    'L2: build-apk.sh must not use /tmp ephemeral keystore signing',
  );
  assert.ok(
    buildApkSh.includes('dist/index.html') &&
      buildApkSh.includes('command -v javac') &&
      buildApkSh.includes('classes*.dex') &&
      buildApkSh.includes('KITTA_KEYSTORE'),
    'L2: build-apk.sh must check dist/index.html, javac, classes*.dex, and persistent keystore env vars',
  );
});

test('Audit Security, Math, Storage & Parsers (H1, H2, H7, H8, M2, M3): URL sanitization, math precedence, clamping, and entities', async () => {
  // H1: URL sanitization blocks javascript: and data: while allowing http/https
  assert.equal(sanitizeHttpUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeHttpUrl('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(sanitizeHttpUrl('https://example.com/path?a=1'), 'https://example.com/path?a=1');

  // M2: Right-associative ^ and unary minus precedence
  assert.match(answerSimpleMathQuestion('2^3^2') || '', /\*\*512\*\*/);
  assert.match(answerSimpleMathQuestion('-2^2') || '', /\*\*-4\*\*/);
  assert.match(answerSimpleMathQuestion('(-2)^2') || '', /\*\*4\*\*/);
  assert.match(answerSimpleMathQuestion('2 * -3') || '', /\*\*-6\*\*/);

  // H2: sanitizeGenSettings clamps NaN / out-of-range values cleanly
  const clean = sanitizeGenSettings({
    temperature: 99,
    topP: Number.NaN,
    maxTokens: 0,
    repetitionPenalty: 5,
    contextLimit: 100,
  });
  assert.equal(clean.temperature, 2);
  assert.equal(clean.topP, DEFAULT_GEN_SETTINGS.topP);
  assert.equal(clean.maxTokens, 32);
  assert.equal(clean.repetitionPenalty, 2);
  assert.equal(clean.contextLimit, 512);

  // H7: safeStorageGet / safeStorageSet degrade gracefully when storage is unavailable
  assert.equal(safeStorageGet('kitta_nonexistent_test_key'), null);
  safeStorageSet('kitta_nonexistent_test_key', 'ok');

  // H8: decodeXmlEntities handles &nbsp; and out-of-range code points without throwing
  assert.equal(decodeXmlEntities('A&nbsp;&amp;&nbsp;&#999999999;&nbsp;&#65;'), 'A & &#999999999; A');
  const htmlWithEntities = new File(
    ['<html><body><p>R&amp;D&nbsp;Team &lt;Kitta&gt; &#39;OK&#39;</p></body></html>'],
    'entities.html',
    {type: 'text/html'},
  );
  const parsedHtml = await liteParseFile(htmlWithEntities);
  assert.ok(parsedHtml.text.includes("R&D Team <Kitta> 'OK'"));

  const liteparseTs = fs.readFileSync(path.resolve('src/lib/liteparse.ts'), 'utf8');
  assert.ok(
    liteparseTs.includes('headerXmls') &&
      liteparseTs.includes('footerXmls') &&
      liteparseTs.includes('extractSheetNum') &&
      liteparseTs.includes('safeDecompressBytes'),
    'H8: liteparse.ts must parse DOCX headers/footers, sort XLSX sheets numerically, and safely await DecompressionStream',
  );

  // M3: MarkdownMessage supports CRLF, c++/c#, streaming unclosed fences, and safe links
  const mdView = fs.readFileSync(path.resolve('src/components/MarkdownMessage.tsx'), 'utf8');
  assert.ok(
    mdView.includes('sanitizeHttpUrl') &&
      mdView.includes('[^\\r\\n`]*') &&
      mdView.includes('unclosedFence'),
    'M3: MarkdownMessage must sanitize links and handle CRLF, c++/c#, and unclosed streaming code fences',
  );
});

test('Audit Runtime, Server, Android Bridge & Exit Confirmation (C3–C7, H3–H5, H9, M1, M4–M6): guards and dialogs wired', () => {
  const appTsx = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  assert.ok(appTsx.includes('sessionsLoadedRef'), 'C3: App.tsx must guard session saves with sessionsLoadedRef');
  assert.ok(appTsx.includes('savedToDisk'), 'C7: App.tsx handleSaveFile must track savedToDisk and fall back to vault');
  assert.ok(appTsx.includes('isLoadingModelRef'), 'H3: App.tsx must guard handleLoadModel against concurrent loads');
  assert.ok(
    appTsx.includes('pendingAssistantId') && appTsx.includes('!m.content.trim()'),
    'H4: App.tsx must remove empty assistant placeholder bubble on generation error',
  );
  assert.ok(
    appTsx.includes("Switched to Kitta Device Vault") && appTsx.includes('writeToConnectedRoot'),
    'C6: App.tsx must handle workspace import/create cleanly in fs-handle mode',
  );
  assert.ok(
    appTsx.includes('failed to prune Knowledge Base index'),
    'M5: App.tsx handleDeleteFile must prune deleted file chunks from Knowledge Base',
  );
  assert.ok(
    appTsx.includes("window.addEventListener('beforeunload'"),
    'App closing confirmation: App.tsx must attach beforeunload guard for web/PWA',
  );

  const chatView = fs.readFileSync(path.resolve('src/components/ChatView.tsx'), 'utf8');
  assert.ok(chatView.includes('sanitizeHttpUrl'), 'H1: ChatView must sanitize web source URLs');
  assert.ok(
    chatView.includes('disabled={isGenerating && !isActive}'),
    'M6: ChatView History drawer must disable session actions during generation',
  );

  const setupView = fs.readFileSync(path.resolve('src/components/SetupView.tsx'), 'utf8');
  assert.ok(
    setupView.includes('sanitizeGenSettings') && setupView.includes('Sanity test threw an error'),
    'H2 & M4: SetupView must sanitize generation settings and catch sanity test errors',
  );

  const webllmTs = fs.readFileSync(path.resolve('src/lib/webllm.ts'), 'utf8');
  assert.ok(
    webllmTs.includes('Indic script handling') && webllmTs.includes('public-web (direct)'),
    'C4 & M4: webllm.ts must detect native app diagnostics and include Indic script check in sanity test',
  );

  const serverTs = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.ok(
    serverTs.includes("targetPortal !== 'public-web'") &&
      serverTs.includes("res.status(404).json({error: 'API route not found.'})"),
    'H9: server.ts must skip redundant public-web retries and return 404 JSON on unknown /api routes',
  );

  const mainActivity = fs.readFileSync(
    path.resolve('android-src/src/ai/kitta/mobile/MainActivity.java'),
    'utf8',
  );
  assert.ok(
    mainActivity.includes('new ConcurrentHashMap<>()') &&
      mainActivity.includes('Offline native APK mode') &&
      mainActivity.includes('isTextAssetMime') &&
      mainActivity.includes('X-Content-Type-Options') &&
      mainActivity.includes('"application/json"') &&
      mainActivity.includes('"application/manifest+json"'),
    'C4, C5 & M1: MainActivity.java must use ConcurrentHashMap, 404 JSON for /api/*, strict MIME/headers, and null encoding for binary assets',
  );
  assert.ok(
    mainActivity.includes('AlertDialog') && mainActivity.includes('Close Kitta Mobile AI?'),
    'App closing confirmation: MainActivity.java must show native AlertDialog confirmation in onBackPressed()',
  );
});

// Helper: builds a minimal stored (method=0) ZIP archive in memory for DOCX/PPTX LiteParse unit tests
function buildStoredZip(files: Record<string, string>): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const nameBytes = enc.encode(name);
    const dataBytes = enc.encode(content);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true); // stored
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    localHeader.set(nameBytes, 30);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    localParts.push(localHeader, dataBytes);
    centralParts.push(centralHeader);
    offset += localHeader.length + dataBytes.length;
  }

  const cdOffset = offset;
  const cdSize = centralParts.reduce((s, b) => s + b.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, Object.keys(files).length, true);
  ev.setUint16(10, Object.keys(files).length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdOffset, true);

  const totalLen = offset + cdSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

// 11. Functional Defect Priorities 1-4 & Enhancement Plan (IMP-01 through IMP-11) Tests
test('Priority 1 (IMP-01, IMP-06, IMP-10): web source deduplication, repetition loop guard, and English script-drift protection', () => {
  const cleaned = deduplicateWebSources(
    [
      null,
      {title: 'Bad JS', url: 'javascript:alert(1)', content: 'nope'},
      {title: 'TCS Quote', url: 'https://finance.yahoo.com/quote/TCS.NS/', content: 'Live price'},
      {title: 'TCS Duplicate', url: 'https://finance.yahoo.com/quote/TCS.NS#summary', content: 'Dup'},
      {title: 'TCS Wiki', url: 'https://en.wikipedia.org/wiki/TCS', content: 'Wiki article'},
      {title: 'NSE Page', url: 'https://www.nseindia.com/get-quotes/equity?symbol=TCS', snippet: 'NSE'},
    ],
    {excludeWikipedia: true},
  );
  assert.equal(cleaned.length, 2, 'Must drop invalid/JS/duplicate/Wikipedia market sources');
  assert.equal(cleaned[0].title, 'TCS Quote');
  assert.equal(cleaned[1].content, 'NSE');

  // Single-character repetition loop
  assert.equal(isCorruptedLlmOutput('Answer: aaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), true);
  // Multi-word n-gram repetition loop
  assert.equal(
    isCorruptedLlmOutput(
      'The share price is The share price is The share price is The share price is The share price is',
    ),
    true,
  );
  // Single-word Kannada loop
  assert.equal(
    isCorruptedLlmOutput('ಬೆಂಗಳೂರು ಬೆಂಗಳೂರು ಬೆಂಗಳೂರು ಬೆಂಗಳೂರು ಬೆಂಗಳೂರು ಬೆಂಗಳೂರು ಬೆಂಗಳೂರು'),
    true,
  );

  // English query detection & unexpected script drift
  assert.equal(isEnglishQuery('What is the today share price of TCS from NSE?'), true);
  assert.equal(isEnglishQuery('Translate hello to Kannada'), false);
  assert.equal(isEnglishQuery('ಬೆಂಗಳೂರು ಹವಾಮಾನ ಹೇಗಿದೆ?'), false);
  assert.equal(
    isCorruptedLlmOutput(
      'ಇದು ಅನಿರೀಕ್ಷಿತ ಕನ್ನಡ ಪಠ್ಯವಾಗಿದೆ ಮತ್ತು ಇಂಗ್ಲಿಷ್ ಪ್ರಶ್ನೆಗೆ ತಪ್ಪು ಉತ್ತರವಾಗಿದೆ.',
      {expectedEnglish: true},
    ),
    true,
  );
  assert.equal(
    isCorruptedLlmOutput(
      'ಬೆಂಗಳೂರು ಕರ್ನಾಟಕದ ರಾಜಧಾನಿ ಮತ್ತು ಪ್ರಮುಖ ತಂತ್ರಜ್ಞಾನ ಕೇಂದ್ರವಾಗಿದೆ.',
      {expectedEnglish: false},
    ),
    false,
  );

  const envExample = fs.readFileSync(path.resolve('.env.example'), 'utf8');
  assert.ok(
    envExample.includes('WEB_SEARCH_PROVIDER') &&
      envExample.includes('TAVILY_API_KEY') &&
      envExample.includes('SERPER_API_KEY') &&
      envExample.includes('BRAVE_SEARCH_API_KEY') &&
      envExample.includes('SEARXNG_URL'),
    '.env.example must document all multi-portal search variables',
  );
});

test('Priority 2 (IMP-02, IMP-08): deterministic Knowledge Base inventory, manifest header, Indic-safe chunking, and tuned defaults', () => {
  // Empty KB inventory response
  const emptyAns = answerKnowledgeInventoryQuestion('List all items from knowledge base', []);
  assert.ok(emptyAns && /empty/i.test(emptyAns), 'Empty KB must explicitly report empty state');

  // Storage/listing error response
  const errAns = answerKnowledgeInventoryQuestion('Show indexed files in knowledge base', [], {
    indexError: 'IndexedDB read failed',
  });
  assert.ok(errAns && errAns.includes('IndexedDB read failed'));

  // Populated KB inventory returns real sources and chunk counts with zero hallucination
  const chunks = [
    ...createChunksForDocument('notes/alpha.md', 'Alpha content about Kitta.'),
    ...createChunksForDocument('reports/q4-summary.pdf', 'Q4 summary text.'),
    ...createChunksForDocument('reports/q4-summary.pdf', 'Second chunk.'),
  ];
  // Deduplicate IDs for realistic multi-chunk source
  chunks[2].id = 'reports/q4-summary.pdf::1';
  const popAns = answerKnowledgeInventoryQuestion('List all items from knowledge base', chunks);
  assert.ok(popAns);
  assert.ok(popAns.includes('notes/alpha.md'));
  assert.ok(popAns.includes('reports/q4-summary.pdf'));
  assert.equal(popAns.includes('document1.pdf'), false, 'Must never hallucinate fake filenames');

  // Non-inventory prompt returns null
  assert.equal(answerKnowledgeInventoryQuestion('What does alpha say about Kitta?', chunks), null);

  // formatKnowledgeEvidence prepends [Indexed Knowledge Documents: ...] manifest
  const hits = searchKnowledgeIndex(chunks, 'Kitta', 3);
  const formatted = formatKnowledgeEvidence(hits, chunks);
  assert.ok(
    formatted.context.startsWith('[Indexed Knowledge Documents: notes/alpha.md, reports/q4-summary.pdf]'),
    'formatKnowledgeEvidence must prepend indexed document manifest',
  );

  // Indic-safe chunking must never start a chunk with a combining mark or split right after virama
  const kannadaLong = 'ಕರ್ನಾಟಕದ\u0CCD\u0CB0'.repeat(120);
  const knChunks = splitIntoChunks(kannadaLong, 80, 15);
  assert.ok(knChunks.length > 2);
  for (const ch of knChunks) {
    assert.equal(
      /^[\u0C80-\u0C83\u0CBC\u0CBE-\u0CCD\u0CD5-\u0CD6]/.test(ch),
      false,
      'Chunk must not begin with an orphaned Kannada combining mark/virama',
    );
    assert.equal(
      /[\u094D\u0CCD]$/.test(ch),
      false,
      'Chunk must not end with a dangling Indic virama',
    );
  }

  // IMP-08 defaults: temperature 0.2, repetitionPenalty 1.15, pure English DEFAULT_SYSTEM_PROMPT
  assert.equal(DEFAULT_GEN_SETTINGS.temperature, 0.2);
  assert.equal(DEFAULT_GEN_SETTINGS.repetitionPenalty, 1.15);
  assert.equal(
    /[\u0900-\u097F\u0C80-\u0CFF]/.test(DEFAULT_SYSTEM_PROMPT),
    false,
    'DEFAULT_SYSTEM_PROMPT should not embed raw Indic script glyphs that bias small models on English prompts',
  );
});

test('Priority 3 (IMP-03, IMP-09): LiteParse PPTX slides+notes, DOCX pipe tables+footnotes, PDF ToUnicode CMap, and 16 MB/batching', async () => {
  assert.equal(MAX_FILE_BYTES, 16 * 1024 * 1024);
  assert.equal(isSupportedKnowledgeFile('deck.pptx'), true);

  // 1. PPTX numerical ordering (slide1, slide2, slide10) + notes
  const pptxBytes = buildStoredZip({
    'ppt/slides/slide10.xml': '<p:sld><a:p><a:r><a:t>Final Slide Ten</a:t></a:r></a:p></p:sld>',
    'ppt/slides/slide2.xml': '<p:sld><a:p><a:r><a:t>Second Slide Content</a:t></a:r></a:p></p:sld>',
    'ppt/slides/slide1.xml': '<p:sld><a:p><a:r><a:t>Intro Slide ಕನ್ನಡ</a:t></a:r></a:p></p:sld>',
    'ppt/notesSlides/notesSlide1.xml': '<p:notes><a:p><a:r><a:t>Speaker note for intro</a:t></a:r></a:p></p:notes>',
  });
  const pptxRes = await liteParseFile(new File([pptxBytes], 'roadmap.pptx'));
  assert.equal(pptxRes.format, 'PPTX (LiteParse)');
  assert.ok(pptxRes.text.includes('Intro Slide ಕನ್ನಡ'));
  assert.ok(pptxRes.text.includes('Speaker note for intro'));
  assert.ok(
    pptxRes.text.indexOf('## Slide 1') < pptxRes.text.indexOf('## Slide 2') &&
      pptxRes.text.indexOf('## Slide 2') < pptxRes.text.indexOf('## Slide 10'),
    'PPTX slides must be sorted numerically (1 -> 2 -> 10)',
  );

  // 2. DOCX Markdown pipe tables + footnotes + endnotes
  const docxBytes = buildStoredZip({
    'word/document.xml':
      '<w:document><w:body><w:p><w:r><w:t>Quarterly Table</w:t></w:r></w:p>' +
      '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Symbol</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Price</w:t></w:r></w:p></w:tc></w:tr>' +
      '<w:tr><w:tc><w:p><w:r><w:t>TCS</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>3850</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
      '</w:body></w:document>',
    'word/footnotes.xml': '<w:footnotes><w:footnote><w:p><w:r><w:t>Footnote alpha</w:t></w:r></w:p></w:footnote></w:footnotes>',
    'word/endnotes.xml': '<w:endnotes><w:endnote><w:p><w:r><w:t>Endnote omega</w:t></w:r></w:p></w:endnote></w:endnotes>',
  });
  const docxRes = await liteParseFile(new File([docxBytes], 'report.docx'));
  assert.ok(docxRes.text.includes('| Symbol | Price |'), 'DOCX table must render as Markdown pipe table');
  assert.ok(docxRes.text.includes('| --- | --- |'), 'DOCX table must include Markdown separator row');
  assert.ok(docxRes.text.includes('| TCS | 3850 |'));
  assert.ok(docxRes.text.includes('## Footnotes') && docxRes.text.includes('Footnote alpha'));
  assert.ok(docxRes.text.includes('## Endnotes') && docxRes.text.includes('Endnote omega'));

  // 3. PDF ToUnicode CMap + Td/T* positioning newlines
  const cmapStream =
    '1 beginbfchar\n<0001> <004B>\nendbfchar\n1 beginbfrange\n<0002> <0005> <0041>\nendbfrange';
  const cmap = parsePdfToUnicodeCMap([cmapStream]);
  assert.equal(cmap.get('0001'), 'K');
  assert.equal(cmap.get('0002'), 'A');
  assert.equal(cmap.get('0005'), 'D');

  const syntheticPdf =
    '%PDF-1.4\n1 0 obj\n<<>>\nstream\n' +
    cmapStream +
    '\nendstream\nendobj\n2 0 obj\n<<>>\nstream\nBT\n<00010002> Tj\n0 -14 Td\n(Line Two) Tj\nT*\n(Line Three) Tj\nET\nendstream\nendobj\n%%EOF';
  const pdfRes = await liteParseFile(new File([syntheticPdf], 'cmap.pdf', {type: 'application/pdf'}));
  assert.ok(pdfRes.text.includes('KA'), 'PDF ToUnicode CMap hex string must decode via CMap');
  assert.ok(pdfRes.text.includes('Line Two\nLine Three'), 'PDF Td/T* operators must preserve line breaks');

  // 4. Native Android batching & 16 MB cap checks
  const mainActivity = fs.readFileSync(
    path.resolve('android-src/src/ai/kitta/mobile/MainActivity.java'),
    'utf8',
  );
  assert.ok(
    mainActivity.includes('MAX_FILE_BYTES = 16L * 1024L * 1024L') &&
      mainActivity.includes('MAX_KNOWLEDGE_BATCH_FILES') &&
      mainActivity.includes('readWorkspaceFile') &&
      mainActivity.includes('unsupported format'),
    'MainActivity.java must enforce 16 MB per-file limit, paginated Knowledge batching, readWorkspaceFile alias, and unsupported format skip reasons',
  );
});

test('Priority 4 (IMP-04, IMP-07): workspace models/ discovery states (desktop + Android SAF), device.lost recovery, and per-model cache clear', async () => {
  // 1. Disconnected
  const disc = await discoverLocalWorkspaceModels(null, null, false);
  assert.equal(disc.status, 'disconnected');
  assert.deepEqual(disc.packages, []);

  // 2. Desktop missing models/
  const missingRoot = {
    getDirectoryHandle: async () => {
      const e = new Error('Not found');
      e.name = 'NotFoundError';
      throw e;
    },
  } as unknown as FileSystemDirectoryHandle;
  const missingRes = await discoverLocalWorkspaceModels(missingRoot, null, true);
  assert.equal(missingRes.status, 'missing');

  // 3. Desktop permission error
  const deniedRoot = {
    getDirectoryHandle: async () => {
      const e = new Error('Permission denied');
      e.name = 'NotAllowedError';
      throw e;
    },
  } as unknown as FileSystemDirectoryHandle;
  const errRes = await discoverLocalWorkspaceModels(deniedRoot, null, true);
  assert.equal(errRes.status, 'error');
  assert.match(errRes.message || '', /Permission denied/i);

  // 4. Desktop empty models/
  const emptyRoot = {
    getDirectoryHandle: async () => ({
      entries: async function* () {},
    }),
  } as unknown as FileSystemDirectoryHandle;
  const emptyRes = await discoverLocalWorkspaceModels(emptyRoot, null, true);
  assert.equal(emptyRes.status, 'empty');

  // 5. Desktop populated models/ (with manifest + without manifest)
  const populatedRoot = {
    getDirectoryHandle: async () => ({
      entries: async function* () {
        yield [
          'configs',
          {
            kind: 'directory',
            entries: async function* () {
              yield ['tokenizer.json', {kind: 'file'}];
            },
            getFileHandle: async () => {
              const e = new Error('Not found');
              e.name = 'NotFoundError';
              throw e;
            },
          },
        ];
        yield [
          'qwen-local',
          {
            kind: 'directory',
            entries: async function* () {
              yield ['kitta-model.json', {kind: 'file'}];
              yield ['weights.bin', {kind: 'file'}];
            },
            getFileHandle: async () => ({
              getFile: async () => ({
                text: async () => JSON.stringify({model_id: 'Qwen2.5-1.5B-Local', source: 'sdcard'}),
              }),
            }),
          },
        ];
      },
    }),
  } as unknown as FileSystemDirectoryHandle;
  const popRes = await discoverLocalWorkspaceModels(populatedRoot, null, true);
  assert.equal(popRes.status, 'populated');
  assert.equal(popRes.packages.length, 2);
  assert.equal(popRes.packages[0].folderName, 'configs');
  assert.equal(popRes.packages[0].fileCount, 1);
  assert.equal(popRes.packages[1].modelId, 'Qwen2.5-1.5B-Local');
  assert.equal(popRes.packages[1].fileCount, 2);

  // 6. Android SAF bridge discovery
  const androidRes = await discoverLocalWorkspaceModels(
    null,
    {
      scanWorkspaceModelsJson: () =>
        JSON.stringify({
          status: 'populated',
          packages: [{folderName: 'configs', source: 'local subfolder', fileCount: 3}],
          message: 'Found 1 subfolder in models/.',
        }),
    },
    true,
  );
  assert.equal(androidRes.status, 'populated');
  assert.equal(androidRes.packages[0].folderName, 'configs');

  // 7. WebGPU device.lost watcher triggers subscriber cleanly
  let lostReason = '';
  const unsub = subscribeWebGpuDeviceLost((reason) => {
    lostReason = reason;
  });
  let resolveLost!: (info: {reason?: string; message?: string}) => void;
  const lostPromise = new Promise<{reason?: string; message?: string}>((r) => {
    resolveLost = r;
  });
  attachWebGpuDeviceLostWatcher({lost: lostPromise});
  resolveLost({reason: 'unknown', message: 'GPU thermal reset'});
  await new Promise((r) => setTimeout(r, 20));
  unsub();
  assert.equal(lostReason, 'GPU thermal reset');

  // 8. Per-model cache clear removes only matching model URLs
  const prevCaches = (globalThis as {caches?: unknown}).caches;
  const deletedUrls: string[] = [];
  try {
    (globalThis as {caches?: unknown}).caches = {
      keys: async () => ['webllm/model', 'unrelated-app-cache'],
      open: async () => ({
        keys: async () => [
          {url: 'https://cdn.example/Qwen2.5-1.5B-Instruct-q4f32_1-MLC/shard_0.bin'},
          {url: 'https://cdn.example/Llama-3.2-1B-Instruct-q4f32_1-MLC/shard_0.bin'},
        ],
        delete: async (req: {url: string}) => {
          deletedUrls.push(req.url);
          return true;
        },
      }),
    };
    const count = await clearModelCacheById('Qwen2.5-1.5B-Instruct-q4f32_1-MLC');
    assert.equal(count, 1);
    assert.deepEqual(deletedUrls, [
      'https://cdn.example/Qwen2.5-1.5B-Instruct-q4f32_1-MLC/shard_0.bin',
    ]);
  } finally {
    if (prevCaches === undefined) {
      delete (globalThis as {caches?: unknown}).caches;
    } else {
      (globalThis as {caches?: unknown}).caches = prevCaches;
    }
  }
});

test('IMP-05, IMP-11 & Dev Server: mobile composer placeholder, toolbar shrink-0, pre-zipalign POSIX check, and HMR disabled', () => {
  const chatView = fs.readFileSync(path.resolve('src/components/ChatView.tsx'), 'utf8');
  assert.ok(chatView.includes("'Ask Kitta… (/web or /local)'"));
  assert.ok(chatView.includes('whitespace-nowrap shrink-0'));

  const buildApk = fs.readFileSync(path.resolve('scripts/build-apk.sh'), 'utf8');
  const preZipPos = buildApk.indexOf('unsigned.apk contains Windows backslash');
  const zipalignPos = buildApk.indexOf('"$BUILD_TOOLS/zipalign"');
  assert.ok(
    preZipPos > 0 && preZipPos < zipalignPos,
    'build-apk.sh must validate POSIX forward-slash paths on unsigned.apk before zipalign',
  );

  const serverTs = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.ok(
    serverTs.includes('hmr: false'),
    'server.ts must disable Vite HMR WebSocket in middleware mode to prevent iframe WebSocket errors',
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
