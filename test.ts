/**
 * Kitta Mobile AI — Root Verification & Regression Test Suite
 * Run via: npm test (or npx tsx test.ts)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  createChunksForDocument,
  searchKnowledgeIndex,
  tokenizeUnicode,
} from './src/lib/knowledge.ts';
import {detectScripts, liteParseFile, normalizeUnicodeText} from './src/lib/liteparse.ts';
import {
  answerLocalTimeQuestion,
  answerSimpleMathQuestion,
  buildContextMessages,
  needsCurrentWebInfo,
  normalizeIndicDigits,
  parseChatCommand,
} from './src/lib/tools.ts';
import {DEFAULT_GEN_SETTINGS} from './src/lib/storage.ts';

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
