import type {
  GenerationSettings,
  LocalModelPackage,
  ModelCatalogItem,
  RuntimeDiagnostics,
} from '../types';
import type {LlmMessage} from './tools';

export const WEBLLM_VERSION = '0.2.86';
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

let cachedModule: WebLLMModule | null = null;
let moduleSource = 'not loaded';
let activeEngine: WebLLMEngine | null = null;
let activeModelId: string | null = null;

export const CURATED_MODELS: ModelCatalogItem[] = [
  {
    id: 'Qwen2.5-3B-Instruct-q4f16_1-MLC',
    name: 'Qwen 2.5 3B Instruct',
    vramMB: 2505,
    family: 'Qwen 2.5',
    tier: 'capable',
    description: 'Highest reasoning, coding, and multilingual quality (English, Kannada & Devanagari).',
  },
  {
    id: 'gemma-2-2b-it-q4f16_1-MLC',
    name: 'Gemma 2 2B Instruct',
    vramMB: 1895,
    family: 'Gemma 2',
    tier: 'capable',
    description: 'Strong Indic tokenizer for crisp Kannada (ಕನ್ನಡ) and Devanagari (देवनागरी) responses.',
  },
  {
    id: 'Llama-3.2-3B-Instruct-q4f16_1-MLC',
    name: 'Llama 3.2 3B Instruct',
    vramMB: 2264,
    family: 'Llama 3.2',
    tier: 'capable',
    description: 'Strong multi-turn instruction following and clear structured synthesis.',
  },
  {
    id: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC',
    name: 'Qwen 2.5 1.5B Instruct',
    vramMB: 1630,
    family: 'Qwen 2.5',
    tier: 'balanced',
    description: 'Balanced mobile quality for coding, local RAG, and Kannada/Devanagari summaries.',
  },
  {
    id: 'Llama-3.2-1B-Instruct-q4f16_1-MLC',
    name: 'Llama 3.2 1B Instruct',
    vramMB: 879,
    family: 'Llama 3.2',
    tier: 'ultra-fast',
    description: 'Compact footprint built for 6 GB Android and iOS devices with fast startup.',
  },
  {
    id: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
    name: 'Qwen 2.5 0.5B Instruct',
    vramMB: 945,
    family: 'Qwen 2.5',
    tier: 'ultra-fast',
    description: 'Lightest model for constrained memory and quick offline responses.',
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

  // 1. Try offline workspace libs/ first when available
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

  // 2. Load from esm.run CDN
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
  const combined: ModelCatalogItem[] = [...CURATED_MODELS];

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

export function getActiveEngine(): WebLLMEngine | null {
  return activeEngine;
}

export function getActiveModelId(): string | null {
  return activeModelId;
}

export async function unloadModel(): Promise<void> {
  if (!activeEngine) return;
  const eng = activeEngine;
  activeEngine = null;
  activeModelId = null;
  try {
    await eng.unload?.();
  } catch {
    // Ignore unload errors
  }
}

export function interruptModelGeneration(): void {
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
  if (!('gpu' in navigator)) {
    throw new Error(
      'WebGPU is not enabled in this browser. Enable WebGPU in Safari/Chrome flags or use a WebGPU-capable device.',
    );
  }

  const {module} = await loadWebLLMRuntime(workspaceRoot);
  if (!module) {
    throw new Error(
      `WebLLM runtime unavailable. Connect to the Internet once or place ${WEBLLM_LOCAL_FILENAME} inside workspace libs/.`,
    );
  }

  await unloadModel();
  onProgress(0.02, `Initializing ${modelId}…`);

  const chatOpts = contextLimit >= 512 ? {context_window_size: contextLimit} : undefined;
  const engine = await module.CreateMLCEngine(
    modelId,
    {
      initProgressCallback: (report) => {
        const pct = typeof report?.progress === 'number' ? report.progress : 0;
        const text = String(report?.text || 'Loading model shards…');
        onProgress(pct, text);
      },
    },
    chatOpts,
  );

  activeEngine = engine;
  activeModelId = modelId;
  onProgress(1, 'Local model ready on WebGPU.');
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
    return {passed: false, details: ['Load a local WebGPU model first to run the quality sanity test.']};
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
  ];

  const details: string[] = [`Model: ${activeModelId}`];
  let allPassed = true;

  for (const test of tests) {
    const start = performance.now();
    const res = (await activeEngine.chat.completions.create({
      messages: [{role: 'user', content: test.prompt}],
      temperature: 0,
      top_p: 1,
      max_tokens: 96,
      stream: false,
    })) as {choices?: Array<{message?: {content?: string}}>};
    const elapsed = Math.round(performance.now() - start);
    const output = String(res?.choices?.[0]?.message?.content || '').trim();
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

  if (webGpuAvailable) {
    try {
      const gpu = (navigator as unknown as {gpu: {requestAdapter: () => Promise<{info?: {vendor?: string; architecture?: string; description?: string}} | null>}}).gpu;
      const adapter = await gpu.requestAdapter();
      if (adapter?.info) {
        const parts = [adapter.info.vendor, adapter.info.architecture, adapter.info.description].filter(Boolean);
        gpuAdapter = parts.length ? parts.join(' · ') : 'WebGPU Adapter Ready';
      } else if (!adapter) {
        gpuAdapter = 'No compatible GPU adapter found';
      }
    } catch {
      gpuAdapter = 'WebGPU present (adapter info restricted)';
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
  try {
    const r = await fetch('/api/health');
    if (r.ok) {
      const data = (await r.json()) as {webSearchProvider?: string};
      if (data.webSearchProvider) webSearchProvider = data.webSearchProvider;
    }
  } catch {
    webSearchProvider = 'offline';
  }

  const serviceWorkerReady = Boolean('serviceWorker' in navigator && navigator.serviceWorker.controller);

  return {
    platform,
    webGpuAvailable,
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
