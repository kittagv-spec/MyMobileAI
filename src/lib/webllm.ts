import type {
  GenerationSettings,
  LocalModelPackage,
  ModelCatalogItem,
  RuntimeDiagnostics,
  WorkspaceModelsDiscovery,
} from '../types';
import {isCorruptedLlmOutput, type LlmMessage} from './tools';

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

const CURATED_FP32_MODELS: ModelCatalogItem[] = [
  {
    id: 'Qwen2.5-1.5B-Instruct-q4f32_1-MLC',
    name: 'Qwen 2.5 1.5B Instruct (FP32 Safe)',
    vramMB: 1880,
    family: 'Qwen 2.5',
    tier: 'balanced',
    description: 'Android WebGPU FP32-safe build for coherent English, Kannada, and Devanagari output.',
  },
  {
    id: 'Llama-3.2-1B-Instruct-q4f32_1-MLC',
    name: 'Llama 3.2 1B Instruct (FP32 Safe)',
    vramMB: 1129,
    family: 'Llama 3.2',
    tier: 'ultra-fast',
    description: 'Compact FP32 mobile build tuned to avoid Adreno/Mali FP16 shader corruption.',
  },
  {
    id: 'gemma-2-2b-it-q4f32_1-MLC',
    name: 'Gemma 2 2B Instruct (FP32 Safe)',
    vramMB: 2150,
    family: 'Gemma 2',
    tier: 'capable',
    description: 'FP32 Indic-capable tokenizer for crisp Kannada (ಕನ್ನಡ) and Devanagari (देवनागरी).',
  },
  {
    id: 'Qwen2.5-3B-Instruct-q4f32_1-MLC',
    name: 'Qwen 2.5 3B Instruct (FP32 Safe)',
    vramMB: 2820,
    family: 'Qwen 2.5',
    tier: 'capable',
    description: 'High-reasoning FP32 build for flagship mobile devices and desktops.',
  },
  {
    id: 'Llama-3.2-3B-Instruct-q4f32_1-MLC',
    name: 'Llama 3.2 3B Instruct (FP32 Safe)',
    vramMB: 2560,
    family: 'Llama 3.2',
    tier: 'capable',
    description: 'FP32 instruction-following build for structured synthesis.',
  },
  {
    id: 'Qwen2.5-0.5B-Instruct-q4f32_1-MLC',
    name: 'Qwen 2.5 0.5B Instruct (FP32 Safe)',
    vramMB: 1060,
    family: 'Qwen 2.5',
    tier: 'ultra-fast',
    description: 'Lightest FP32 build for constrained mobile RAM.',
  },
];

const CURATED_FP16_MODELS: ModelCatalogItem[] = [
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

export const CURATED_MODELS: ModelCatalogItem[] = CURATED_FP32_MODELS;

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

export function getCuratedModels(): ModelCatalogItem[] {
  if (typeof navigator !== 'undefined' && detectPlatform() === 'Android') {
    return CURATED_FP32_MODELS;
  }
  return [...CURATED_FP16_MODELS, ...CURATED_FP32_MODELS];
}

export function getFullModelCatalog(): ModelCatalogItem[] {
  const baseCurated = getCuratedModels();
  const list = cachedModule?.prebuiltAppConfig?.model_list;
  if (!Array.isArray(list) || list.length === 0) {
    return baseCurated;
  }

  const curatedMap = new Map(baseCurated.map((m) => [m.id, m]));
  const combined: ModelCatalogItem[] = [...baseCurated];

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

let activeLoadSeq = 0;

export type WebGpuReadinessStatus =
  | 'ready'
  | 'webgpu-unavailable'
  | 'adapter-unavailable'
  | 'adapter-error';

export interface WebGpuReadinessResult {
  status: WebGpuReadinessStatus;
  adapterName?: string;
  message: string;
}

export type ModelLoadStage =
  | 'webgpu-check'
  | 'adapter-request'
  | 'runtime-load'
  | 'model-download'
  | 'engine-init'
  | 'coherence-check';

interface WebGpuDeviceLike {
  lost?: Promise<{reason?: string; message?: string}>;
}

interface WebGpuAdapterLike {
  info?: {vendor?: string; architecture?: string; description?: string};
  requestDevice?: () => Promise<WebGpuDeviceLike>;
}

interface NavigatorGpuLike {
  gpu?: {
    requestAdapter?: () => Promise<WebGpuAdapterLike | null>;
  };
}

type DeviceLostListener = (reason: string) => void;
const deviceLostListeners = new Set<DeviceLostListener>();

export function subscribeWebGpuDeviceLost(listener: DeviceLostListener): () => void {
  deviceLostListeners.add(listener);
  return () => {
    deviceLostListeners.delete(listener);
  };
}

export async function handleWebGpuDeviceLost(reason: string): Promise<void> {
  await unloadModel();
  for (const listener of deviceLostListeners) {
    try {
      listener(reason);
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function attachWebGpuDeviceLostWatcher(device: WebGpuDeviceLike | null | undefined): void {
  if (!device?.lost || typeof device.lost.then !== 'function') return;
  void device.lost.then((info) => {
    if (info?.reason === 'destroyed') return;
    const msg = info?.message || info?.reason || 'WebGPU device was lost.';
    void handleWebGpuDeviceLost(msg);
  });
}

export async function checkWebGpuReadiness(
  navOverride?: NavigatorGpuLike | null,
): Promise<WebGpuReadinessResult> {
  const nav =
    navOverride !== undefined
      ? navOverride
      : typeof navigator !== 'undefined'
        ? (navigator as unknown as NavigatorGpuLike)
        : null;

  if (!nav || !('gpu' in nav) || !nav.gpu || typeof nav.gpu.requestAdapter !== 'function') {
    return {
      status: 'webgpu-unavailable',
      message:
        '[WebGPU Unavailable] WebGPU API is not enabled in this browser. Enable WebGPU in Chrome/Safari or use a WebGPU-capable device.',
    };
  }

  try {
    const adapter = await nav.gpu.requestAdapter();
    if (!adapter) {
      return {
        status: 'adapter-unavailable',
        message:
          '[GPU Adapter Unavailable] WebGPU is present, but no compatible GPU adapter could be acquired (the GPU may be blocklisted, busy, or lack WebGPU driver support).',
      };
    }
    const parts = [
      adapter.info?.vendor,
      adapter.info?.architecture,
      adapter.info?.description,
    ].filter(Boolean);
    return {
      status: 'ready',
      adapterName: parts.length > 0 ? parts.join(' · ') : 'WebGPU Adapter Ready',
      message: 'WebGPU adapter ready.',
    };
  } catch (err) {
    return {
      status: 'adapter-error',
      message: `[GPU Adapter Error] Failed to request WebGPU adapter: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function classifyModelLoadError(
  err: unknown,
  stage: ModelLoadStage,
  modelId: string,
): Error {
  const raw = err instanceof Error ? err.message : String(err || 'Unknown model load error');
  if (/^\[(WebGPU|GPU Adapter|Model Download|Model Cache|Engine Init|Coherence Check|Runtime)/i.test(raw)) {
    return err instanceof Error ? err : new Error(raw);
  }
  const lower = raw.toLowerCase();

  if (
    lower.includes('quota') ||
    lower.includes('cache') ||
    lower.includes('storage') ||
    lower.includes('indexeddb') ||
    lower.includes('idb') ||
    lower.includes('opfs')
  ) {
    return new Error(
      `[Model Cache/Storage] Could not cache ${modelId} (${raw}). Free device storage or clear cached models in Setup and retry.`,
    );
  }

  if (
    stage === 'model-download' ||
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network') ||
    lower.includes('err_internet') ||
    lower.includes('http 4') ||
    lower.includes('http 5') ||
    lower.includes('404') ||
    lower.includes('cors') ||
    lower.includes('download')
  ) {
    return new Error(
      `[Model Download] Failed to download ${modelId} (${raw}). Check your internet connection and retry.`,
    );
  }

  if (
    lower.includes('adapter') ||
    lower.includes('webgpu') ||
    lower.includes('device lost') ||
    lower.includes('out of memory') ||
    lower.includes('oom') ||
    lower.includes('shader') ||
    lower.includes('buffer') ||
    lower.includes('vulkan')
  ) {
    return new Error(
      `[WebGPU Init] GPU initialization or memory allocation failed for ${modelId} (${raw}). Try a smaller *-q4f32_1-MLC model.`,
    );
  }

  const stageLabel =
    stage === 'runtime-load'
      ? 'Runtime Load'
      : stage === 'coherence-check'
        ? 'Coherence Check'
        : 'Engine Init';
  return new Error(`[${stageLabel}] Failed to initialize ${modelId}: ${raw}`);
}

export function setWebLLMModuleForTest(mod: WebLLMModule | null, source = 'test-mock'): void {
  cachedModule = mod;
  moduleSource = mod ? source : 'not loaded';
}

export async function resetWebLLMStateForTest(): Promise<void> {
  await unloadModel();
  cachedModule = null;
  moduleSource = 'not loaded';
}

export function getActiveEngine(): WebLLMEngine | null {
  return activeEngine;
}

export function getActiveModelId(): string | null {
  return activeModelId;
}

export async function unloadModel(): Promise<void> {
  activeLoadSeq++;
  const eng = activeEngine;
  activeEngine = null;
  activeModelId = null;
  if (!eng) return;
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

async function verifyEngineCoherence(engine: WebLLMEngine): Promise<{ok: boolean; sample: string}> {
  try {
    const res = (await engine.chat.completions.create({
      messages: [{role: 'user', content: 'What is 2 + 2? Reply with the number 4.'}],
      temperature: 0,
      top_p: 1,
      max_tokens: 24,
      stream: false,
    })) as {choices?: Array<{message?: {content?: string}}>};
    const out = String(res?.choices?.[0]?.message?.content || '').trim();
    if (!out || isCorruptedLlmOutput(out)) {
      return {ok: false, sample: out};
    }
    const coherent = /\b4\b|\bfour\b/i.test(out) || /[a-zA-Z]{2,}/.test(out);
    return {ok: coherent, sample: out};
  } catch {
    return {ok: false, sample: ''};
  }
}

async function safeUnloadEngine(engine: WebLLMEngine | null): Promise<void> {
  if (!engine) return;
  try {
    await engine.unload?.();
  } catch {
    // Ignore cleanup errors on already-failed engine
  }
}

export async function loadModelById(
  modelId: string,
  contextLimit: number,
  onProgress: (progress: number, text: string) => void,
  workspaceRoot?: FileSystemDirectoryHandle | null,
  navOverride?: NavigatorGpuLike | null,
): Promise<string> {
  let stage: ModelLoadStage = 'webgpu-check';
  onProgress(0.01, 'Checking WebGPU & GPU adapter…');

  const readiness = await checkWebGpuReadiness(navOverride);
  if (readiness.status !== 'ready') {
    throw new Error(readiness.message);
  }

  stage = 'runtime-load';
  const {module} = await loadWebLLMRuntime(workspaceRoot);
  if (!module) {
    throw new Error(
      `[Runtime Load] WebLLM runtime unavailable. Connect to the Internet once or place ${WEBLLM_LOCAL_FILENAME} inside workspace libs/.`,
    );
  }

  // Always unload any previous model cleanly and stamp a fresh load generation token
  await unloadModel();
  const loadSeq = ++activeLoadSeq;

  const safeCtx =
    typeof navigator !== 'undefined' && detectPlatform() === 'Android'
      ? Math.min(contextLimit || 2048, 2048)
      : contextLimit;
  const chatOpts = safeCtx >= 512 ? {context_window_size: safeCtx} : undefined;

  let engine: WebLLMEngine | null = null;
  let resolvedId = modelId;

  const initOne = async (targetId: string, labelPrefix: string) => {
    stage = 'engine-init';
    onProgress(0.03, `${labelPrefix}${targetId}…`);
    return module.CreateMLCEngine(
      targetId,
      {
        initProgressCallback: (report) => {
          if (loadSeq !== activeLoadSeq) return;
          const pct = typeof report?.progress === 'number' ? report.progress : 0;
          const text = String(report?.text || 'Loading model shards…');
          if (/fetch|download|shard|param|weight/i.test(text)) {
            stage = 'model-download';
          } else if (/compil|shader|gpu|finish|init/i.test(text)) {
            stage = 'engine-init';
          }
          onProgress(pct, text);
        },
      },
      chatOpts,
    );
  };

  try {
    engine = await initOne(resolvedId, 'Initializing ');

    if (loadSeq !== activeLoadSeq) {
      await safeUnloadEngine(engine);
      engine = null;
      throw new Error(`[Engine Init] Load of ${resolvedId} was superseded by a newer model action.`);
    }

    stage = 'coherence-check';
    onProgress(0.96, 'Verifying WebGPU shader coherence…');
    let check = await verifyEngineCoherence(engine);

    if (!check.ok && /-q4f16_1-MLC$/i.test(resolvedId)) {
      const fp32Id = resolvedId.replace(/-q4f16_1-MLC$/i, '-q4f32_1-MLC');
      const prebuiltIds = new Set(
        (cachedModule?.prebuiltAppConfig?.model_list || []).map((m) => m.model_id).filter(Boolean),
      );
      await safeUnloadEngine(engine);
      engine = null;
      if (prebuiltIds.size === 0 || prebuiltIds.has(fp32Id)) {
        resolvedId = fp32Id;
        engine = await initOne(
          resolvedId,
          'FP16 shaders unstable on this GPU — switching to FP32 safe ',
        );
        if (loadSeq !== activeLoadSeq) {
          await safeUnloadEngine(engine);
          engine = null;
          throw new Error(`[Engine Init] Load of ${resolvedId} was superseded by a newer model action.`);
        }
        stage = 'coherence-check';
        onProgress(0.97, 'Verifying FP32 model coherence…');
        check = await verifyEngineCoherence(engine);
      }
    }

    if (!check.ok) {
      await safeUnloadEngine(engine);
      engine = null;
      throw new Error(
        `[Coherence Check] This device's WebGPU driver produced corrupted output for ${resolvedId}. Try a smaller *-q4f32_1-MLC model or use Web Search mode.`,
      );
    }

    if (loadSeq !== activeLoadSeq) {
      await safeUnloadEngine(engine);
      engine = null;
      throw new Error(`[Engine Init] Load of ${resolvedId} was cancelled before activation.`);
    }

    activeEngine = engine;
    activeModelId = resolvedId;
    onProgress(1, 'Local model ready on WebGPU (verified).');
    return resolvedId;
  } catch (err) {
    await safeUnloadEngine(engine);
    if (loadSeq === activeLoadSeq) {
      activeEngine = null;
      activeModelId = null;
    }
    throw classifyModelLoadError(err, stage, resolvedId);
  }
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

  let full = '';
  try {
    const stream = (await activeEngine.chat.completions.create(req)) as AsyncIterable<{
      choices?: Array<{delta?: {content?: string}}>;
    }>;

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
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err || '');
    if (/device\s*lost|gpu\s*device|vulkan\s*lost|context\s*lost/i.test(msg)) {
      await handleWebGpuDeviceLost(msg);
    }
    throw err;
  }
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
    {
      name: 'Indic script handling (Kannada / Devanagari)',
      prompt: 'Write a short greeting in Kannada (ಕನ್ನಡ) or Hindi (देवनागरी) using native Unicode script.',
      check: (out: string) => /[\u0C80-\u0CFF\u0900-\u097F]/.test(out),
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

export async function discoverLocalWorkspaceModels(
  workspaceRoot: FileSystemDirectoryHandle | null,
  androidBridge?: {scanWorkspaceModelsJson?: () => string} | null,
  workspaceConnected = Boolean(workspaceRoot),
): Promise<WorkspaceModelsDiscovery> {
  // 1. Android SAF bridge discovery (uses persisted workspace tree URI)
  if (!workspaceRoot && androidBridge?.scanWorkspaceModelsJson) {
    try {
      const raw = androidBridge.scanWorkspaceModelsJson();
      const parsed = JSON.parse(raw) as {
        status?: WorkspaceModelsDiscovery['status'];
        packages?: LocalModelPackage[];
        message?: string;
      };
      const status = parsed.status || (parsed.packages?.length ? 'populated' : 'empty');
      const packages = Array.isArray(parsed.packages)
        ? parsed.packages.slice().sort((a, b) => a.folderName.localeCompare(b.folderName))
        : [];
      return {
        status,
        packages,
        message: parsed.message,
      };
    } catch (err) {
      return {
        status: 'error',
        packages: [],
        message: `Failed to inspect workspace models/: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  if (!workspaceRoot) {
    return {
      status: workspaceConnected ? 'error' : 'disconnected',
      packages: [],
      message: workspaceConnected
        ? 'Connected workspace handle is unavailable for models/ inspection. Reconnect the workspace folder in Files.'
        : undefined,
    };
  }

  let modelsDir: FileSystemDirectoryHandle;
  try {
    modelsDir = await workspaceRoot.getDirectoryHandle('models', {create: false});
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    const msg = err instanceof Error ? err.message : String(err);
    if (name === 'NotFoundError' || /not\s*found/i.test(msg)) {
      return {
        status: 'missing',
        packages: [],
        message: 'Connected workspace does not contain a models/ folder yet.',
      };
    }
    return {
      status: 'error',
      packages: [],
      message: `Unable to access workspace models/ folder: ${msg}`,
    };
  }

  const packages: LocalModelPackage[] = [];
  try {
    const dirIter = (
      modelsDir as unknown as {
        entries: () => AsyncIterable<[string, FileSystemHandle]>;
      }
    ).entries();

    for await (const [folderName, handle] of dirIter) {
      if (folderName.startsWith('.')) continue;
      if (handle.kind === 'file') continue;
      const dirHandle = handle as FileSystemDirectoryHandle;
      let fileCount = 0;
      try {
        const subIter = (
          dirHandle as unknown as {entries?: () => AsyncIterable<[string, FileSystemHandle]>}
        ).entries?.();
        if (subIter) {
          for await (const [childName] of subIter) {
            if (!childName.startsWith('.')) fileCount++;
          }
        }
      } catch {
        // File count is optional metadata
      }
      try {
        const manifestHandle = await dirHandle.getFileHandle('kitta-model.json', {create: false});
        const text = await (await manifestHandle.getFile()).text();
        const parsed = JSON.parse(text) as {model_id?: string; source?: string};
        if (!parsed.model_id) {
          packages.push({
            folderName,
            fileCount,
            error: 'kitta-model.json is missing model_id.',
          });
        } else {
          packages.push({
            folderName,
            modelId: parsed.model_id,
            source: parsed.source || 'local workspace',
            fileCount,
          });
        }
      } catch (err) {
        const errName = err instanceof Error ? err.name : '';
        const errMsg = err instanceof Error ? err.message : String(err);
        if (errName === 'NotFoundError' || /not\s*found/i.test(errMsg)) {
          packages.push({
            folderName,
            source: 'local subfolder (no kitta-model.json)',
            fileCount,
          });
        } else {
          packages.push({
            folderName,
            fileCount,
            error: errMsg || 'Unable to read kitta-model.json',
          });
        }
      }
    }
  } catch (err) {
    return {
      status: 'error',
      packages: [],
      message: `Unable to enumerate models/ subfolders: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  packages.sort((a, b) => a.folderName.localeCompare(b.folderName));
  if (packages.length === 0) {
    return {
      status: 'empty',
      packages: [],
      message: 'models/ folder exists, but contains no model subfolders yet.',
    };
  }
  return {
    status: 'populated',
    packages,
    message: `Found ${packages.length} subfolder${packages.length === 1 ? '' : 's'} in models/.`,
  };
}

export async function scanLocalWorkspaceModels(
  workspaceRoot: FileSystemDirectoryHandle | null,
  androidBridge?: {scanWorkspaceModelsJson?: () => string} | null,
): Promise<LocalModelPackage[]> {
  const result = await discoverLocalWorkspaceModels(workspaceRoot, androidBridge, Boolean(workspaceRoot));
  return result.packages;
}

export async function clearWebLLMBrowserCache(): Promise<number> {
  if (typeof caches === 'undefined') return 0;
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

export async function clearModelCacheById(modelId: string): Promise<number> {
  if (typeof caches === 'undefined' || !modelId.trim()) return 0;
  if (activeModelId === modelId) {
    await unloadModel();
  }
  const needle = modelId.toLowerCase();
  const baseNeedle = needle.replace(/-mlc$/i, '');
  const names = await caches.keys();
  let deletedEntries = 0;

  for (const name of names) {
    if (!/webllm|mlc|tvm|wasm/i.test(name)) continue;
    const cache = await caches.open(name);
    const reqs = await cache.keys();
    for (const req of reqs) {
      const urlLower = req.url.toLowerCase();
      if (urlLower.includes(needle) || urlLower.includes(baseNeedle)) {
        const ok = await cache.delete(req);
        if (ok) deletedEntries++;
      }
    }
  }
  return deletedEntries;
}

export async function collectRuntimeDiagnostics(): Promise<RuntimeDiagnostics> {
  const platform = detectPlatform();
  const readiness = await checkWebGpuReadiness();
  const webGpuAvailable = readiness.status === 'ready';
  const gpuAdapter =
    readiness.status === 'ready'
      ? readiness.adapterName || 'WebGPU Adapter Ready'
      : readiness.status === 'webgpu-unavailable'
        ? 'WebGPU API unavailable'
        : readiness.status === 'adapter-unavailable'
          ? 'No compatible GPU adapter found'
          : 'WebGPU adapter acquisition failed';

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
  let availablePortals: string[] = ['public-web'];
  const isNativeHost =
    typeof window !== 'undefined' &&
    (window.location.hostname === 'kitta.local' ||
      Boolean(
        (window as Window & {KittaAndroid?: {isNativeApp?: () => boolean}}).KittaAndroid?.isNativeApp?.(),
      ));
  if (!isNativeHost) {
    try {
      const r = await fetch('/api/health');
      const ct = r.headers.get('content-type') || '';
      if (r.ok && ct.includes('application/json')) {
        const data = (await r.json()) as {
          webSearchProvider?: string;
          availablePortals?: string[];
        };
        if (data.webSearchProvider) webSearchProvider = data.webSearchProvider;
        if (Array.isArray(data.availablePortals) && data.availablePortals.length > 0) {
          availablePortals = data.availablePortals;
        }
      }
    } catch {
      webSearchProvider = navigator.onLine ? 'public-web' : 'offline';
    }
  } else {
    webSearchProvider = navigator.onLine ? 'public-web (direct)' : 'offline';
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
    availablePortals,
  };
}
