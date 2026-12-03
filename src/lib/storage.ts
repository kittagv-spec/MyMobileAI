import type {
  ChatSession,
  GenerationSettings,
  KnowledgeChunk,
  SearchBackendId,
  WebSearchProviderId,
  WebSearchProviderSettings,
  WebSearchSettings,
  WorkspaceFile,
} from '../types';

const DB_NAME = 'kitta-mobile-ai-v5';
const DB_VERSION = 1;
const STORE_KV = 'kv';
const STORE_FILES = 'files';

export const DEFAULT_SYSTEM_PROMPT =
  'You are Kitta, a precise on-device mobile AI assistant. ' +
  'Always respond in clear, fluent English, regardless of the language of the user\'s message or source material. ' +
  'You can read, understand, and translate content in Kannada, Devanagari, Hindi, and other languages — when the user writes or shares material in another language, understand it fully and explain or answer in English (quoting brief original passages only when helpful). ' +
  'When VERIFIED WEB SOURCES [W#] or LOCAL KNOWLEDGE EXCERPTS [K#] are provided, base your answer strictly on those sources, cite [W#] or [K#] for factual claims, distinguish facts from inference, and clearly note any gaps. ' +
  'Never invent facts, prices, filenames, URLs, or citations that are not present in the provided sources. Do not merely copy snippets; synthesize a direct answer to the question. Avoid repetitive output.';

export const DEFAULT_GEN_SETTINGS: GenerationSettings = {
  temperature: 0.2,
  topP: 0.9,
  maxTokens: 1024,
  repetitionPenalty: 1.15,
  contextLimit: 4096,
};

const SEARCH_BACKENDS: SearchBackendId[] = ['tavily', 'serper', 'brave', 'searxng', 'public-web'];
const SEARCH_PROVIDER_IDS: WebSearchProviderId[] = ['auto', ...SEARCH_BACKENDS];

export const DEFAULT_WEB_SETTINGS: WebSearchSettings = {
  enabled: true,
  topic: 'general',
  depth: 'advanced',
  provider: 'auto',
  providers: {
    tavily: {enabled: true, apiKey: '', endpoint: ''},
    serper: {enabled: true, apiKey: '', endpoint: ''},
    brave: {enabled: true, apiKey: '', endpoint: ''},
    searxng: {enabled: true, apiKey: '', endpoint: ''},
    'public-web': {enabled: true, apiKey: '', endpoint: ''},
  },
};

function sanitizeProviderSettings(
  raw: unknown,
  fallback: WebSearchProviderSettings,
): WebSearchProviderSettings {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Partial<WebSearchProviderSettings>;
  return {
    enabled: typeof p.enabled === 'boolean' ? p.enabled : fallback.enabled,
    apiKey: typeof p.apiKey === 'string' ? p.apiKey.trim().slice(0, 200) : fallback.apiKey,
    endpoint: typeof p.endpoint === 'string' ? p.endpoint.trim().slice(0, 500) : fallback.endpoint,
  };
}

export function sanitizeWebSettings(draft: Partial<WebSearchSettings>): WebSearchSettings {
  const providers = {...DEFAULT_WEB_SETTINGS.providers};
  const rawProviders =
    draft.providers && typeof draft.providers === 'object' ? draft.providers : {};
  for (const id of SEARCH_BACKENDS) {
    providers[id] = sanitizeProviderSettings(
      (rawProviders as Record<string, unknown>)[id === 'public-web' ? 'publicWeb' : id] ??
        (rawProviders as Record<string, unknown>)[id],
      providers[id],
    );
  }
  return {
    enabled: typeof draft.enabled === 'boolean' ? draft.enabled : DEFAULT_WEB_SETTINGS.enabled,
    topic: draft.topic === 'news' || draft.topic === 'finance' ? draft.topic : 'general',
    depth: draft.depth === 'basic' ? 'basic' : 'advanced',
    provider: SEARCH_PROVIDER_IDS.includes(draft.provider as WebSearchProviderId)
      ? (draft.provider as WebSearchProviderId)
      : 'auto',
    providers,
  };
}

const STARTER_FILES: WorkspaceFile[] = [
  {
    path: 'README.md',
    name: 'README.md',
    content: `# Kitta Mobile AI Workspace

Welcome to your cross-platform local workspace with LiteParse document extraction for English, Kannada (ಕನ್ನಡ), and Devanagari (देवनागरी).

## Folder Structure
- notes/ — Markdown notes, multilingual summaries, and scratchpads
- projects/ — Source files you can edit and ask Project AI about
- knowledge/ — Documents indexed locally (TXT, MD, PDF, DOCX, XLSX) with Unicode NFC normalization

## Multilingual Notes
- ಕನ್ನಡ: ನಿಮ್ಮ ದಾಖಲೆಗಳನ್ನು ಆಫ್‌ಲೈನ್‌ನಲ್ಲಿ ಹುಡುಕಿ ಮತ್ತು ವಿಶ್ಲೇಷಿಸಿ.
- देवनागरी: अपने दस्तावेज़ों को ऑफ़लाइन इंडेक्स करें और सटीक उत्तर प्राप्त करें।`,
    size: 685,
    updatedAt: new Date().toISOString(),
    origin: 'vault',
  },
  {
    path: 'notes/agent-playbook.md',
    name: 'agent-playbook.md',
    content: `# Mobile Agent Playbook

## Quality-First Mode
- Deep Quality is enabled by default for thorough, verified responses even if extra seconds are taken.
- Use Qwen 2.5 3B, Gemma 2 2B, or Qwen 2.5 1.5B for the strongest Kannada (ಕನ್ನಡ) and Devanagari (देवनागरी) fluency.

## Fast Commands
- Prefix with /web to force live web synthesis (auto-queries Kannada & Hindi Wikipedia when Indic script is detected).
- Prefix with /local to keep inference strictly on-device.
- Kannada & Devanagari numerals (ಉದಾ: ೨೫೦ * ೧೨, २५० + ७५) are supported natively.`,
    size: 620,
    updatedAt: new Date().toISOString(),
    origin: 'vault',
  },
];

export class StorageError extends Error {
  readonly key?: string;
  readonly cause?: unknown;

  constructor(message: string, options?: {key?: string; cause?: unknown}) {
    super(message);
    this.name = 'StorageError';
    this.key = options?.key;
    this.cause = options?.cause;
  }
}

function toStorageError(action: string, key: string, err: unknown): StorageError {
  const detail = err instanceof Error ? err.message : String(err);
  const isQuotaExceeded =
    typeof DOMException !== 'undefined' &&
    err instanceof DOMException &&
    (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED');

  return new StorageError(
    isQuotaExceeded
      ? `On-device storage is full while trying to ${action} "${key}". Free up space and retry.`
      : `Failed to ${action} "${key}" in on-device storage: ${detail}`,
    {key, cause: err},
  );
}

// Cache a single IDB connection for the app lifetime — opening a new handle
// per read/write leaks connections and blocks future schema upgrades.
let dbPromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_KV)) {
        db.createObjectStore(STORE_KV);
      }
      if (!db.objectStoreNames.contains(STORE_FILES)) {
        db.createObjectStore(STORE_FILES, {keyPath: 'path'});
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // If the connection is closed or a newer version is requested elsewhere,
      // drop the cached handle so the next call reopens cleanly.
      db.onclose = () => {
        if (dbPromise) {
          dbPromise = null;
        }
      };
      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          // Ignore
        }
        if (dbPromise) {
          dbPromise = null;
        }
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
    req.onblocked = () => {
      dbPromise = null;
      reject(new Error('IndexedDB open blocked by another connection'));
    };
  });
  return dbPromise;
}

// localStorage can throw in Safari Private mode and restricted WebViews —
// every access must go through these safe wrappers.
export function safeStorageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function safeStorageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch (err) {
    console.warn(`[storage] Could not persist "${key}" to localStorage.`, err);
  }
}

export async function idbGet<T>(key: string): Promise<T | undefined> {
  try {
    const db = await openDatabase();
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readonly');
      const req = tx.objectStore(STORE_KV).get(key);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB read failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB read aborted'));
    });
  } catch (err) {
    // Reads still fall back to defaults, but surface the failure instead of hiding it.
    console.warn(`[storage] Could not read "${key}" from IndexedDB.`, err);
    return undefined;
  }
}

export async function idbSet<T>(key: string, value: T): Promise<void> {
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readwrite');
      tx.objectStore(STORE_KV).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  } catch (err) {
    // Persistence failures must reach the caller so the UI never reports false success.
    throw toStorageError('save', key, err);
  }
}

export async function loadVaultFiles(): Promise<WorkspaceFile[]> {
  try {
    const db = await openDatabase();
    const rows = await new Promise<WorkspaceFile[]>((resolve, reject) => {
      const tx = db.transaction(STORE_FILES, 'readonly');
      const req = tx.objectStore(STORE_FILES).getAll();
      req.onsuccess = () => resolve((req.result as WorkspaceFile[]) || []);
      req.onerror = () => reject(req.error);
    });
    const initialized = await idbGet<boolean>('vault_initialized');
    if (!initialized && rows.length === 0) {
      for (const file of STARTER_FILES) {
        await saveVaultFile(file);
      }
      await idbSet('vault_initialized', true);
      return [...STARTER_FILES];
    }
    return rows.sort((a, b) => a.path.localeCompare(b.path));
  } catch (err) {
    console.warn('[storage] Could not load the device vault; using starter files.', err);
    return [...STARTER_FILES];
  }
}

export async function saveVaultFile(file: WorkspaceFile): Promise<void> {
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_FILES, 'readwrite');
      tx.objectStore(STORE_FILES).put(file);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  } catch (err) {
    throw toStorageError('save file', file.path, err);
  }
}

export async function deleteVaultFile(path: string): Promise<void> {
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_FILES, 'readwrite');
      tx.objectStore(STORE_FILES).delete(path);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  } catch (err) {
    throw toStorageError('delete file', path, err);
  }
}

export async function loadSessions(): Promise<ChatSession[]> {
  const stored = await idbGet<ChatSession[]>('chat_sessions');
  if (Array.isArray(stored) && stored.length > 0) {
    return stored;
  }
  return [];
}

export async function saveSessions(sessions: ChatSession[]): Promise<void> {
  await idbSet('chat_sessions', sessions.slice(0, 40));
}

export async function loadKnowledgeChunks(): Promise<KnowledgeChunk[]> {
  const stored = await idbGet<KnowledgeChunk[]>('knowledge_chunks');
  return Array.isArray(stored) ? stored : [];
}

export async function saveKnowledgeChunks(chunks: KnowledgeChunk[]): Promise<void> {
  try {
    await idbSet('knowledge_chunks', chunks);
  } catch (err) {
    throw new StorageError(
      'Failed to save knowledge chunks to IndexedDB',
      { key: 'knowledge_chunks', cause: err }
    );
  }
}

/**
 * Evicts all but the most recent `keepCount` chat sessions to free IndexedDB
 * space when the storage quota is reached. Returns the number of sessions
 * removed.
 */
export async function evictOldSessions(keepCount = 10): Promise<number> {
  const sessions = await loadSessions();
  if (sessions.length <= keepCount) return 0;
  const kept = sessions.slice(-keepCount);
  await saveSessions(kept);
  return sessions.length - keepCount;
}

export function loadSystemPrompt(): string {
  return safeStorageGet('kitta_system_prompt') || DEFAULT_SYSTEM_PROMPT;
}

export function saveSystemPrompt(value: string): void {
  safeStorageSet('kitta_system_prompt', value);
}

export function loadMemoryNotes(): string {
  return safeStorageGet('kitta_memory_notes') || '';
}

export function saveMemoryNotes(value: string): void {
  safeStorageSet('kitta_memory_notes', value);
}

export function sanitizeGenSettings(draft: Partial<GenerationSettings>): GenerationSettings {
  return {
    temperature: clampNum(draft.temperature, 0, 2, DEFAULT_GEN_SETTINGS.temperature),
    topP: clampNum(draft.topP, 0.05, 1, DEFAULT_GEN_SETTINGS.topP),
    maxTokens: Math.round(clampNum(draft.maxTokens, 32, 4096, DEFAULT_GEN_SETTINGS.maxTokens)),
    repetitionPenalty: clampNum(draft.repetitionPenalty, 0.8, 2, DEFAULT_GEN_SETTINGS.repetitionPenalty),
    contextLimit: Math.round(clampNum(draft.contextLimit, 512, 8192, DEFAULT_GEN_SETTINGS.contextLimit)),
  };
}

export function loadGenSettings(): GenerationSettings {
  try {
    const raw = safeStorageGet('kitta_gen_settings');
    if (raw) {
      return sanitizeGenSettings(JSON.parse(raw) as Partial<GenerationSettings>);
    }
  } catch {
    // Fallback to defaults
  }
  return {...DEFAULT_GEN_SETTINGS};
}

export function saveGenSettings(settings: GenerationSettings): void {
  safeStorageSet('kitta_gen_settings', JSON.stringify(sanitizeGenSettings(settings)));
}

export function loadWebSettings(): WebSearchSettings {
  try {
    const raw = safeStorageGet('kitta_web_settings');
    if (raw) {
      return sanitizeWebSettings(JSON.parse(raw) as Partial<WebSearchSettings>);
    }
  } catch {
    // Fallback
  }
  return {...DEFAULT_WEB_SETTINGS, providers: {...DEFAULT_WEB_SETTINGS.providers}};
}

export function saveWebSettings(settings: WebSearchSettings): void {
  safeStorageSet('kitta_web_settings', JSON.stringify(sanitizeWebSettings(settings)));
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
