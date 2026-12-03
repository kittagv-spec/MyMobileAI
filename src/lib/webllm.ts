import type {
  GenerationSettings,
  LocalModelPackage,
  ModelCatalogItem,
  RuntimeDiagnostics,
  WorkspaceFile,
} from '../types';
import {
  getKittaAndroidBridge,
  isNativeInferenceAvailable,
  isRunningInsideNativeApp,
} from './nativeBridge';
import type {LlmMessage} from './tools';

export const WEBLLM_VERSION = '0.2.86';

// Mobile-aware model catalog filtering
export const MOBILE_MODELS = [
  { model_id: 'gemma-2.7b', vram_required_MB: 2048 },
  { model_id: 'gemma-2.13b', vram_required_MB: 4096 },
  { model_id: 'gemma-2.34b', vram_required_MB: 8192 },
];

// VRAM warnings
export function checkVram(modelId: string): string {
  const model = MOBILE_MODELS.find(m => m.model_id === modelId);
  if (model) {
    const vram = model.vram_required_MB;
    if (vram > 2048) {
      return `This model requires ${vram} MB of VRAM. Please ensure your device has sufficient memory.`;
    }
  }
  return '';
}
export const WEBLLM_LOCAL_FILENAME = `web-llm-${WEBLLM_VERSION}.js`;

interface WebLLMEngine {
  chat: {
    completions: {
      create: (req: {
        messages: LlmMessage[];
        temperature?: number;
        top_p?: number;
        max_tokens?: number;
        repetition_penalty?: number;
        stream?: boolean;
      }) => Promise<
        | AsyncIterable<{choices?: Array<{delta?: {content?: string}}>}>
        | {choices?: Array<{message?: {content?: string}}>}
      >;
    };
  };
  unload?: () => Promise<void>;
  interruptGenerate?: () => void;
}

interface WebLLMModule {
  CreateMLCEngine: (
    modelId: string,
    opts?: {
      initProgressCallback?: (report: {progress?: number; text?: string}) => void;
      appConfig?: unknown;
    },
    chatOpts?: {context_window_size?: number},
  ) => Promise<WebLLMEngine>;
  prebuiltAppConfig?: {
    model_list?: Array<{
      model_id?: string;
      vram_required_MB?: number;
      model?: string;
      model_lib?: string;
    }>;
  };
}

interface NativeEngine {
  kind: 'native';
  modelId: string;
}

type ActiveEngine = WebLLMEngine | NativeEngine;

interface NativeRequest {
  text: string;
  onDelta: (fullText: string) => void;
  resolve: (text: string) => void;
  reject: (err: unknown) => void;
  signal: AbortSignal;
}

let cachedModule: WebLLMModule | null = null;
let moduleSource = 'not loaded';
let activeEngine: ActiveEngine | null = null;
let activeModelId: string | null = null;
const nativeRequests = new Map<string, NativeRequest>();
let modelLoadingPromise: Promise<void> | null = null;
let modelUnloadPromise: Promise<void> | null = null;
// Monotonic load sequence: every public load/unload bumps it. An in-flight
// loadModelById that finds its sequence stale disposes its engine and exits
// without touching active state — rapid model switching can never race.
let loadGeneration = 0;

function isNativeEngine(engine: ActiveEngine | null): engine is NativeEngine {
  return Boolean(engine && 'kind' in engine && engine.kind === 'native');
}

// The Android host streams native tokens back through these globals. They are
// installed lazily so desktop/iOS builds never pay for native plumbing.
function ensureNativeCallbacks(): void {
  if (typeof window === 'undefined') return;
  const win = window as unknown as {
    __kittaOnNativeToken?: (requestId: string, token: string) => void;
    __kittaOnNativeDone?: (requestId: string) => void;
    __kittaOnNativeError?: (requestId: string, message: string) => void;
    __kittaNativeModelLoaded?: (modelName: string) => void;
    __kittaNativeModelError?: (message: string) => void;
    __kittaNativeModelLoading?: (modelName: string) => void;
  };
  if (!win.__kittaOnNativeToken) win.__kittaOnNativeToken = (requestId, token) => {
    const req = nativeRequests.get(requestId);
    if (!req || req.signal.aborted) return;
    req.text += token;
    req.onDelta(req.text);
  };
  if (!win.__kittaOnNativeDone) win.__kittaOnNativeDone = (requestId) => {
    const req = nativeRequests.get(requestId);
    if (!req) return;
    nativeRequests.delete(requestId);
    req.resolve(req.text);
  };
  if (!win.__kittaOnNativeError) win.__kittaOnNativeError = (requestId, message) => {
    const req = nativeRequests.get(requestId);
    if (!req) return;
    nativeRequests.delete(requestId);
    req.reject(new Error(message || 'Native inference failed.'));
  };
  win.__kittaNativeModelLoaded = (modelName) => {
    activeEngine = {kind: 'native', modelId: `GGUF:${modelName}`};
    activeModelId = `GGUF:${modelName}`;
    window.dispatchEvent(new CustomEvent('kitta-native-model-loaded', {detail: {modelId: activeModelId}}));
  };
  win.__kittaNativeModelError = (message) => {
    window.dispatchEvent(new CustomEvent('kitta-native-model-error', {detail: {message}}));
  };
  win.__kittaNativeModelLoading = (modelName) => {
    window.dispatchEvent(new CustomEvent('kitta-native-model-loading', {detail: {modelName}}));
  };
}

export const CURATED_MODELS: ModelCatalogItem[] = [
  {
    id: 'Qwen2.5-1.5B-Instruct-q4f32_1-MLC',
    name: 'Qwen 2.5 1.5B Instruct (FP32 ? Android Safe)',
    vramMB: 1889,
    family: 'Qwen 2.5',
    tier: 'capable',
    description: 'FP32 weights prevent mobile WebGPU FP16 gibberish while keeping strong English & Indic quality.',
  },
  {
    id: 'Llama-3.2-1B-Instruct-q4f32_1-MLC',
    name: 'Llama 3.2 1B Instruct (FP32 ? Android Safe)',
    vramMB: 1129,
    family: 'Llama 3.2',
    tier: 'balanced',
    description: 'Fast, crash-free FP32 model tuned for Android WebGPU phones.',
  },
  {
    id: 'Qwen2.5-0.5B-Instruct-q4f32_1-MLC',
    name: 'Qwen 2.5 0.5B Instruct (FP32 ? Ultra-Light)',
    vramMB: 1060,
    family: 'Qwen 2.5',
    tier: 'ultra-fast',
    description: 'Lightest FP32 model for low-RAM devices.',
  },
  {
    id: 'Qwen2.5-3B-Instruct-q4f16_1-MLC',
    name: 'Qwen 2.5 3B Instruct (FP16 ? High-VRAM)',
    vramMB: 2505,
    family: 'Qwen 2.5',
    tier: 'capable',
    description: 'Highest reasoning, coding, and multilingual quality on 8+ GB devices.',
  },
  {
    id: 'gemma-2-2b-it-q4f16_1-MLC',
    name: 'Gemma 2 2B Instruct (FP16)',
    vramMB: 1895,
    family: 'Gemma 2',
    tier: 'capable',
    description: 'Strong Indic tokenizer for Kannada and Devanagari on supported GPUs.',
  },
  {
    id: 'Llama-3.2-3B-Instruct-q4f16_1-MLC',
    name: 'Llama 3.2 3B Instruct (FP16)',
    vramMB: 2264,
    family: 'Llama 3.2',
    tier: 'capable',
    description: 'Strong multi-turn instruction following and clear structured synthesis.',
  },
];

export function detectPlatform(): 'iOS' | 'Android' | 'Desktop' {
  const ua = navigator.userAgent || '';
  if (/iPad|iPhone|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
    return 'iOS';
  }
  if (/Android/i.test(ua)) {
    return 'Android';
  }
  return 'Desktop';
}

export async function loadWebLLMRuntime(
  workspaceRoot?: FileSystemDirectoryHandle | null,
): Promise<{module: WebLLMModule | null; source: string}> {
  if (cachedModule) {
    return {module: cachedModule, source: moduleSource};
  }

  // 1. Try bundled build asset first (works offline, no workspaceRoot needed).
  //    Vite copies public/libs/ to dist/libs/, and the APK serves it from
  //    kitta.local/libs/web-llm-0.2.86.js via shouldInterceptRequest.
  try {
    const bundledUrl = `/libs/${WEBLLM_LOCAL_FILENAME}`;
    const mod = (await import(/* @vite-ignore */ bundledUrl)) as WebLLMModule;
    cachedModule = mod;
    moduleSource = `bundled asset (/libs/${WEBLLM_LOCAL_FILENAME})`;
    return {module: cachedModule, source: moduleSource};
  } catch {
    // Fall through to workspace libs / CDN.
  }

  // 2. Try offline workspace libs/ first when available
  if (workspaceRoot) {
    try {
      const libsDir = await workspaceRoot.getDirectoryHandle('libs', {create: false});
      const fh = await libsDir.getFileHandle(WEBLLM_LOCAL_FILENAME, {create: false});
      const file = await fh.getFile();
      const blobUrl = URL.createObjectURL(
        new Blob([await file.arrayBuffer()], {type: 'text/javascript'}),
      );
      try {
        const mod = (await import(/* @vite-ignore */ blobUrl)) as WebLLMModule;
        cachedModule = mod;
        moduleSource = 'workspace libs/ (offline)';
        return {module: cachedModule, source: moduleSource};
      } finally {
        setTimeout(() => URL.revokeObjectURL(blobUrl), 15000);
      }
    } catch {
      // Fallback to CDN
    }
  }

  // 3. Load from esm.run CDN
  try {
    const cdnUrl = `https://esm.run/@mlc-ai/web-llm@${WEBLLM_VERSION}`;
    const mod = (await import(/* @vite-ignore */ cdnUrl)) as WebLLMModule;
    cachedModule = mod;
    moduleSource = `CDN (${WEBLLM_VERSION})`;
    return {module: cachedModule, source: moduleSource};
  } catch {
    moduleSource = 'unavailable (offline)';
    return {module: null, source: moduleSource};
  }
}

export function getFullModelCatalog(): ModelCatalogItem[] {
  const list = cachedModule?.prebuiltAppConfig?.model_list;
  if (!Array.isArray(list) || list.length === 0) {
    return CURATED_MODELS;
  }

  const curatedMap = new Map(CURATED_MODELS.map((m) => [m.id, m]));
  const combined: ModelCatalogItem[] = CURATED_MODELS.map((m) => {
    const raw = list.find((entry) => entry.model_id === m.id);
    return raw ? {...m, modelUrl: raw.model, modelLib: raw.model_lib} : m;
  });

  for (const raw of list) {
    const id = raw.model_id;
    if (!id || curatedMap.has(id)) continue;
    combined.push({
      id,
      name: id.replace(/-MLC$/i, '').replace(/-/g, ' '),
      vramMB: raw.vram_required_MB ? Math.round(raw.vram_required_MB) : undefined,
      family: id.split('-')[0] || 'WebLLM',
      tier: 'catalog',
      description: 'Prebuilt MLC / WebLLM catalogue package.',
      modelUrl: raw.model,
      modelLib: raw.model_lib,
    });
  }

  return combined;
}


export function loadNativeModelFromWorkspace(relativePath: string, contextLimit = 4096): boolean {
  const bridge = getKittaAndroidBridge();
  if (!bridge?.loadNativeModelFromWorkspace || !isNativeInferenceAvailable()) return false;
  ensureNativeCallbacks();
  try {
    bridge.loadNativeModelFromWorkspace(relativePath, contextLimit);
    return true;
  } catch {
    return false;
  }
}

export function requestNativeModelSelection(): boolean {
  const bridge = getKittaAndroidBridge();
  if (!bridge?.selectNativeModel || !isNativeInferenceAvailable()) return false;
  ensureNativeCallbacks();
  try {
    bridge.selectNativeModel();
    return true;
  } catch {
    return false;
  }
}

export function getActiveEngine(): ActiveEngine | null {
  return activeEngine;
}

export function isUsingNativeInference(): boolean {
  return isNativeEngine(activeEngine);
}

export function getActiveModelId(): string | null {
  return activeModelId;
}

async function unloadEngine(): Promise<void> {
  if (!activeEngine) return;
  const eng = activeEngine;
  activeEngine = null;
  activeModelId = null;

  if (isNativeEngine(eng)) {
    try {
      getKittaAndroidBridge()?.unloadNativeModel?.();
    } catch {
      // Ignore native unload errors
    }
    return;
  }

  try {
    await eng.unload?.();
  } catch {
    // Ignore unload errors
  }
}

export async function unloadModel(): Promise<void> {
  // Invalidate any in-flight loadModelById before tearing down the engine.
  loadGeneration++;
  await unloadEngine();
}

export function interruptModelGeneration(): void {
  if (isNativeEngine(activeEngine)) {
    try {
      getKittaAndroidBridge()?.interruptNativeGeneration?.();
    } catch {
      // Ignore interrupt errors
    }
    return;
  }
  try {
    activeEngine?.interruptGenerate?.();
  } catch {
    // Ignore interrupt errors
  }
}


export async function loadModelById(
  modelId: string,
  contextLimit: number,
  onProgress: (progress: number, text: string) => void,
  workspaceRoot?: FileSystemDirectoryHandle | null,
): Promise<void> {
  const gen = ++loadGeneration;
  const isStale = () => gen !== loadGeneration;
  const hasWebGpu = typeof navigator !== 'undefined' && 'gpu' in navigator;

  // 1. Native Android inference is the fallback when WebGPU is unavailable.
  if (!hasWebGpu) {
    if (isStale()) return;
    throw new Error(
      '[init:webgpu-unavailable] WebGPU is not available in this WebView and no native Android inference engine is bundled. ' +
        'Enable WebGPU or install a build that includes the native inference backend.',
    );
  }

  // 2. Prefer WebLLM on WebGPU.
  onProgress(0.01, 'Loading WebLLM runtime…');
  const {module, source} = await loadWebLLMRuntime(workspaceRoot);
  if (isStale()) return; // superseded while the runtime was loading
  if (!module) {
    if (isStale()) return;
    throw new Error(
      `[init:runtime-unavailable] WebLLM runtime could not be loaded (${source}). ` +
        `Connect to the Internet once or place ${WEBLLM_LOCAL_FILENAME} inside workspace libs/.`,
    );
  }

  await unloadEngine();
  if (isStale()) return;
  onProgress(0.02, `Initializing ${modelId}…`);

  const chatOpts = contextLimit >= 512 ? {context_window_size: contextLimit} : undefined;
  try {
    const engine = await module.CreateMLCEngine(
      modelId,
      {
        initProgressCallback: (report) => {
          if (isStale()) return;
          const pct = typeof report?.progress === 'number' ? report.progress : 0;
          const text = String(report?.text || 'Loading model shards…');
          onProgress(pct, text);
        },
      },
      chatOpts,
    );

    if (isStale()) {
      // A newer load/unload superseded this one — dispose quietly.
      try {
        await engine.unload?.();
      } catch {
        // Ignore
      }
      return;
    }

    activeEngine = engine;
    activeModelId = modelId;
    onProgress(1, 'Local model ready on WebGPU.');
  } catch (err) {
    if (isStale()) return;
    // A broken/unsupported WebGPU adapter should not strand the user: try native.
    await unloadEngine();
    if (isStale()) return;
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`[init:model-load] Failed to initialize ${modelId}: ${detail}`);
  }
}

async function streamNativeCompletion(
  engine: NativeEngine,
  params: {
    messages: LlmMessage[];
    genSettings: GenerationSettings;
    signal: AbortSignal;
    onDelta: (fullText: string) => void;
  },
): Promise<string> {
  const bridge = getKittaAndroidBridge();
  if (!bridge?.generateNative) {
    throw new Error('Native Android inference bridge is not available.');
  }
  ensureNativeCallbacks();

  const requestId = `native-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const payload = JSON.stringify({
    requestId,
    modelId: engine.modelId,
    messages: params.messages,
    temperature: params.genSettings.temperature,
    topP: params.genSettings.topP,
    maxTokens: params.genSettings.maxTokens,
    repetitionPenalty: params.genSettings.repetitionPenalty,
  });

  return new Promise<string>((resolve, reject) => {
    const abortError = new DOMException('Generation cancelled.', 'AbortError');
    let settled = false;

    const cleanup = () => {
      params.signal.removeEventListener('abort', onAbort);
      nativeRequests.delete(requestId);
    };
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };
    const onAbort = () => {
      try {
        bridge.interruptNativeGeneration?.();
      } catch {
        // Ignore interrupt errors
      }
      settle(() => reject(abortError));
    };

    if (params.signal.aborted) {
      settle(() => reject(abortError));
      return;
    }

    nativeRequests.set(requestId, {
      text: '',
      onDelta: params.onDelta,
      resolve: (text) => settle(() => resolve(text)),
      reject: (err) => settle(() => reject(err)),
      signal: params.signal,
    });
    params.signal.addEventListener('abort', onAbort, {once: true});

    try {
      const started = bridge.generateNative?.(payload);
      if (!started) {
        settle(() => reject(new Error('Native inference bridge refused the request.')));
      }
    } catch (err) {
      settle(() => reject(err));
    }
  });
}

export async function streamLocalCompletion(params: {
  messages: LlmMessage[];
  genSettings: GenerationSettings;
  signal: AbortSignal;
  onDelta: (fullText: string) => void;
}): Promise<string> {
  const {messages, genSettings, signal, onDelta} = params;
  if (!activeEngine) {
    throw new Error('No local model loaded.');
  }

  if (isNativeEngine(activeEngine)) {
    return streamNativeCompletion(activeEngine, params);
  }

  const req: {
    messages: LlmMessage[];
    temperature: number;
    top_p: number;
    max_tokens: number;
    repetition_penalty?: number;
    stream: true;
  } = {
    messages,
    temperature: genSettings.temperature,
    top_p: genSettings.topP,
    max_tokens: genSettings.maxTokens,
    stream: true,
  };
  if (genSettings.repetitionPenalty && genSettings.repetitionPenalty !== 1) {
    req.repetition_penalty = genSettings.repetitionPenalty;
  }

  const stream = (await activeEngine.chat.completions.create(req)) as AsyncIterable<{
    choices?: Array<{delta?: {content?: string}}>;
  }>;

  let full = '';
  for await (const chunk of stream) {
    if (signal.aborted) {
      interruptModelGeneration();
      break;
    }
    const delta = chunk?.choices?.[0]?.delta?.content || '';
    if (delta) {
      full += delta;
      onDelta(full);
    }
  }
  return full;
}

export async function runModelSanityTest(): Promise<{
  passed: boolean;
  details: string[];
}> {
  if (!activeEngine || !activeModelId) {
    return {
      passed: false,
      details: ['Load a local model first (WebGPU or native Android) to run the quality sanity test.'],
    };
  }

  const tests = [
    {
      name: 'Arithmetic precision',
      prompt: 'Calculate 17 * 23 and answer with only the final integer.',
      check: (out: string) => /\b391\b/.test(out),
    },
    {
      name: 'Coherent English reasoning',
      prompt: 'In one clear sentence, explain why local on-device AI protects user privacy.',
      check: (out: string) => out.trim().length >= 25 && /[a-zA-Z]{4,}/.test(out),
    },
    {
      name: 'Indic script handling',
      prompt:
        'Translate "Hello, how are you?" into Kannada and reply with only the Kannada text.',
      check: (out: string) => /[\u0C80-\u0CFF\u0900-\u097F]/.test(out),
    },
  ];

  const details: string[] = [`Model: ${activeModelId}`];
  let allPassed = true;
  const engine = activeEngine;

  for (const test of tests) {
    const start = performance.now();
    let output = '';
    if (isNativeEngine(engine)) {
      output = (
        await streamLocalCompletion({
          messages: [{role: 'user', content: test.prompt}],
          genSettings: {
            temperature: 0,
            topP: 1,
            maxTokens: 96,
            repetitionPenalty: 1,
            contextLimit: 2048,
          },
          signal: new AbortController().signal,
          onDelta: () => {},
        })
      ).trim();
    } else {
      const res = (await engine.chat.completions.create({
        messages: [{role: 'user', content: test.prompt}],
        temperature: 0,
        top_p: 1,
        max_tokens: 96,
        stream: false,
      })) as {choices?: Array<{message?: {content?: string}}>};
      output = String(res?.choices?.[0]?.message?.content || '').trim();
    }
    const elapsed = Math.round(performance.now() - start);
    const ok = test.check(output);
    if (!ok) allPassed = false;
    details.push(`${ok ? 'PASS' : 'FAIL'} · ${test.name} (${elapsed} ms): "${output.slice(0, 140)}"`);
  }

  return {passed: allPassed, details};
}

export async function scanLocalWorkspaceModels(
  workspaceRoot: FileSystemDirectoryHandle | null,
): Promise<LocalModelPackage[]> {
  if (!workspaceRoot) return [];
  const packages: LocalModelPackage[] = [];
  try {
    const modelsDir = await workspaceRoot.getDirectoryHandle('models', {create: false});
    const dirIter = (
      modelsDir as unknown as {
        entries: () => AsyncIterable<[string, FileSystemHandle]>;
      }
    ).entries();

    for await (const [folderName, handle] of dirIter) {
      if (handle.kind !== 'directory') continue;
      const dirHandle = handle as FileSystemDirectoryHandle;
      try {
        const manifestHandle = await dirHandle.getFileHandle('kitta-model.json', {create: false});
        const text = await (await manifestHandle.getFile()).text();
        const parsed = JSON.parse(text) as {model_id?: string; source?: string};
        if (!parsed.model_id) {
          packages.push({
            folderName,
            error: 'kitta-model.json is missing model_id.',
          });
        } else {
          packages.push({
            folderName,
            modelId: parsed.model_id,
            source: parsed.source || 'local workspace',
          });
        }
      } catch (err) {
        packages.push({
          folderName,
          error: err instanceof Error ? err.message : 'Unable to read kitta-model.json',
        });
      }
    }
  } catch {
    return [];
  }
  return packages;
}

const MODEL_WEIGHT_RE = /\.(bin|onnx|gguf|task|tflite|safetensors|mlpackage|mlmodel)$/i;

export interface NativeModelFolderInfo {
  folderName: string;
  weightCount: number;
  hasMlcConfig?: boolean;
  hasManifest?: boolean;
  ggufFiles?: string[];
  files?: string[];
}

export function scanModelPackagesFromFiles(
  files: WorkspaceFile[],
  nativeModelFolders?: NativeModelFolderInfo[],
  /** Optional synchronous on-demand reader for lazy workspace file contents
   *  (e.g. KittaAndroid.readWorkspaceFile). Used to read kitta-model.json
   *  manifests for lazy entries whose content is empty on Android. */
  readLazyFile?: (path: string) => string | null,
): LocalModelPackage[] {
  const packages: LocalModelPackage[] = [];
  const handled = new Set<string>();

  for (const mf of nativeModelFolders || []) {
    handled.add(mf.folderName);
    const totalFiles = mf.files?.length || mf.weightCount || 0;
    const ggufs = mf.ggufFiles || [];
    if (ggufs.length > 0) {
      packages.push({
        folderName: mf.folderName,
        modelId: ggufs[0],
        source: `models/${mf.folderName}/${ggufs[0]}`,
        fileCount: totalFiles,
      });
      continue;
    }
    if (!mf.hasManifest && !mf.hasMlcConfig && mf.weightCount === 0) {
      packages.push({
        folderName: mf.folderName,
        fileCount: totalFiles,
        error: 'Incomplete model folder ? no manifest or model weight files found.',
      });
      continue;
    }
    if (mf.weightCount === 0) {
      packages.push({
        folderName: mf.folderName,
        fileCount: totalFiles,
        error: 'Incomplete model folder ? config found but 0 weight shards.',
      });
      continue;
    }
    packages.push({
      folderName: mf.folderName,
      modelId: mf.folderName,
      source: 'local workspace',
      fileCount: totalFiles,
    });
  }

  // Direct .gguf files placed at models/<file>.gguf
  for (const f of files) {
    const topGguf = /^models\/([^/]+\.gguf)$/i.exec(f.path);
    if (topGguf) {
      packages.push({
        folderName: topGguf[1],
        modelId: topGguf[1],
        source: f.path,
        fileCount: 1,
      });
    }
  }

  const dirs = new Map<string, {manifest?: string; hasConfig: boolean; fileCount: number; hasWeights: boolean; gguf?: string}>();
  for (const f of files) {
    const m = /^models\/([^/]+)\/(.+)$/.exec(f.path);
    if (!m || handled.has(m[1])) continue;
    const [, folder, inner] = m;
    const entry = dirs.get(folder) || {hasConfig: false, fileCount: 0, hasWeights: false};
    entry.fileCount++;
    if (MODEL_WEIGHT_RE.test(f.name)) entry.hasWeights = true;
    if (/\.gguf$/i.test(f.name) && !entry.gguf) entry.gguf = f.name;
    if (/^(mlc-chat-config|ndarray-cache)\.json$/i.test(inner)) entry.hasConfig = true;
    if (/^kitta-model\.json$/i.test(inner)) {
      if (f.content) {
        entry.manifest = f.content;
      } else if (f.lazy && readLazyFile) {
        // Lazy workspace file: content was not delivered in the scan payload.
        // Read the manifest on demand via the native bridge so local model
        // identification works on Android without a real FileSystemDirectoryHandle.
        try {
          const raw = readLazyFile(f.path);
          if (raw) {
            const payload = JSON.parse(raw) as {content?: string; error?: string};
            if (!payload.error && typeof payload.content === 'string') {
              entry.manifest = payload.content;
            }
          }
        } catch {
          // Keep manifest undefined; the folder will be reported as incomplete.
        }
      }
    }
    dirs.set(folder, entry);
  }

  for (const [folderName, entry] of dirs) {
    if (entry.gguf) {
      packages.push({
        folderName,
        modelId: entry.gguf,
        source: `models/${folderName}/${entry.gguf}`,
        fileCount: entry.fileCount,
      });
      continue;
    }
    if (entry.manifest === undefined && !entry.hasWeights && !entry.hasConfig) {
      packages.push({
        folderName,
        fileCount: entry.fileCount,
        error: 'Incomplete model folder ? no manifest or model weight files found.',
      });
      continue;
    }
    if (entry.manifest === undefined) {
      packages.push({
        folderName,
        modelId: entry.hasConfig ? folderName : undefined,
        source: entry.hasConfig ? 'local workspace' : undefined,
        fileCount: entry.fileCount,
      });
      continue;
    }
    try {
      const parsed = JSON.parse(entry.manifest) as {model_id?: string; source?: string};
      if (!parsed.model_id) {
        packages.push({folderName, fileCount: entry.fileCount, error: 'kitta-model.json is missing model_id.'});
      } else {
        packages.push({
          folderName,
          modelId: parsed.model_id,
          source: parsed.source || 'local workspace',
          fileCount: entry.fileCount,
        });
      }
    } catch (err) {
      packages.push({
        folderName,
        fileCount: entry.fileCount,
        error: err instanceof Error ? err.message : 'Unable to read kitta-model.json',
      });
    }
  }
  return packages.sort((a, b) => a.folderName.localeCompare(b.folderName));
}

export async function clearModelCache(modelId: string): Promise<number> {
  if (!('caches' in window) || !modelId) return 0;
  const needle = modelId.toLowerCase();
  let deleted = 0;
  for (const name of await caches.keys()) {
    const cache = await caches.open(name);
    for (const req of await cache.keys()) {
      if (req.url.toLowerCase().includes(needle)) {
        await cache.delete(req);
        deleted++;
      }
    }
  }
  return deleted;
}

export async function clearWebLLMBrowserCache(): Promise<number> {
  if (!('caches' in window)) return 0;
  const names = await caches.keys();
  let deleted = 0;
  for (const name of names) {
    if (/webllm|mlc|tvm|wasm/i.test(name)) {
      await caches.delete(name);
      deleted++;
    }
  }
  return deleted;
}

export async function collectRuntimeDiagnostics(): Promise<RuntimeDiagnostics> {
  const platform = detectPlatform();
  const webGpuAvailable = 'gpu' in navigator;
  let gpuAdapter = webGpuAvailable ? 'Available' : 'Unavailable';
  let webGpuInitStatus: 'available' | 'not-available' | 'adapter-failure' | 'unavailable' = 'unavailable';

  if (webGpuAvailable) {
    try {
      const gpu = (navigator as unknown as {gpu: {requestAdapter: () => Promise<{info?: {vendor?: string; architecture?: string; description?: string}; requestDevice?: () => Promise<{lost: Promise<{reason?: string; message?: string}>}>} | null>}}).gpu;
      const adapter = await gpu.requestAdapter();
      if (adapter?.info) {
        const parts = [adapter.info.vendor, adapter.info.architecture, adapter.info.description].filter(Boolean);
        gpuAdapter = parts.length ? parts.join(' · ') : 'WebGPU Adapter Ready';
        webGpuInitStatus = 'available';
      } else if (!adapter) {
        gpuAdapter = 'No compatible GPU adapter found';
        webGpuInitStatus = 'adapter-failure';
      }
      // Surface GPU resets (device.lost) as a clear recovery state instead of
      // letting token generation hang silently.
      if (adapter?.requestDevice) {
        try {
          const device = await adapter.requestDevice();
          device.lost.then((info) => {
            console.warn('[webgpu] Device lost:', info.reason, info.message);
          }).catch(() => {});
        } catch {
          // Device request is best-effort diagnostics only.
        }
      }
    } catch {
      // WebGPU API present but initialization failed (e.g., adapter acquisition error)
      gpuAdapter = 'WebGPU present (adapter acquisition failed)';
      webGpuInitStatus = 'adapter-failure';
    }
  }

  let storageUsedMB: number | null = null;
  let storageQuotaMB: number | null = null;
  if (navigator.storage?.estimate) {
    try {
      const est = await navigator.storage.estimate();
      if (typeof est.usage === 'number') storageUsedMB = Math.round(est.usage / (1024 * 1024));
      if (typeof est.quota === 'number') storageQuotaMB = Math.round(est.quota / (1024 * 1024));
    } catch {
      // Ignore
    }
  }

  let webSearchProvider = 'public-web';
  if (isRunningInsideNativeApp()) {
    // The standalone APK has no backend — /api/* returns a JSON 404 by design.
    // Report the real capability instead of probing a route that cannot exist.
    webSearchProvider = navigator.onLine ? 'public-web (direct)' : 'offline';
  } else {
    try {
      const r = await fetch('/api/health');
      if (r.ok) {
        const data = (await r.json()) as {webSearchProvider?: string};
        if (data.webSearchProvider) webSearchProvider = data.webSearchProvider;
      } else {
        webSearchProvider = 'unreachable';
      }
    } catch {
      webSearchProvider = 'offline';
    }
  }

  const serviceWorkerReady = Boolean('serviceWorker' in navigator && navigator.serviceWorker.controller);

  return {
    platform,
    webGpuAvailable,
    webGpuInitStatus,
    nativeInferenceAvailable: isNativeInferenceAvailable(),
    gpuAdapter,
    secureContext: window.isSecureContext,
    fsAccessSupported: 'showDirectoryPicker' in window,
    serviceWorkerReady,
    webllmSource: moduleSource,
    storageUsedMB,
    storageQuotaMB,
    webSearchProvider,
  };
}
