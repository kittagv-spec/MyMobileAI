import type {
  ChatSession,
  GenerationSettings,
  KnowledgeChunk,
  WebSearchSettings,
  WorkspaceFile,
} from '../types';

const DB_NAME = 'kitta-mobile-ai-v5';
const DB_VERSION = 1;
const STORE_KV = 'kv';
const STORE_FILES = 'files';

export const DEFAULT_SYSTEM_PROMPT =
  'You are Kitta Mobile AI, a high-precision local AI agent fluent in English, Kannada, and Devanagari scripts (Hindi, Marathi, Sanskrit). Prioritize accuracy, clarity, and completeness over speed. Always reply strictly in the same language and script the user writes in: answer English questions in clear English, Kannada questions in authentic Kannada Unicode, and Hindi/Marathi/Sanskrit questions in authentic Devanagari Unicode unless asked to translate or transliterate. Never mix scripts unexpectedly or repeat phrases. Break complex problems down methodically, verify calculations, code, and edge cases, and organize the response cleanly. Never fabricate facts, document names, document contents, live quotes, or citations. Ground factual claims in supplied [W1], [W2] web sources or [K1], [K2] knowledge excerpts.';

export const DEFAULT_GEN_SETTINGS: GenerationSettings = {
  temperature: 0.2,
  topP: 0.9,
  maxTokens: 768,
  repetitionPenalty: 1.15,
  contextLimit: 2048,
};

export const DEFAULT_WEB_SETTINGS: WebSearchSettings = {
  portal: 'auto',
  proxyBaseUrl: '',
  topic: 'general',
  depth: 'advanced',
};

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

let cachedDbPromise: Promise<IDBDatabase> | null = null;

export function resetDatabaseConnectionForTest(): void {
  cachedDbPromise = null;
}

function openDatabase(): Promise<IDBDatabase> {
  if (cachedDbPromise) {
    return cachedDbPromise;
  }
  const promise = new Promise<IDBDatabase>((resolve, reject) => {
    try {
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
        db.onversionchange = () => {
          db.close();
          if (cachedDbPromise === promise) cachedDbPromise = null;
        };
        db.onclose = () => {
          if (cachedDbPromise === promise) cachedDbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        if (cachedDbPromise === promise) cachedDbPromise = null;
        reject(req.error);
      };
    } catch (err) {
      if (cachedDbPromise === promise) cachedDbPromise = null;
      reject(err);
    }
  });
  cachedDbPromise = promise;
  return promise;
}

export async function idbGet<T>(key: string): Promise<T | undefined> {
  try {
    const db = await openDatabase();
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readonly');
      const req = tx.objectStore(STORE_KV).get(key);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return undefined;
  }
}

export interface IdbSetOptions {
  throwOnError?: boolean;
}

function normalizeStorageError(err: unknown, fallbackMessage: string): Error {
  if (err instanceof Error) return err;
  if (err && typeof err === 'object' && 'message' in err) {
    const e = new Error(String((err as {message?: unknown}).message || fallbackMessage));
    if ('name' in err && typeof (err as {name?: unknown}).name === 'string') {
      e.name = (err as {name: string}).name;
    }
    return e;
  }
  return new Error(err ? String(err) : fallbackMessage);
}

export async function idbSet<T>(key: string, value: T, options?: IdbSetOptions): Promise<void> {
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readwrite');
      const req = tx.objectStore(STORE_KV).put(value, key);
      let settled = false;
      const fail = (err: unknown, fallback: string) => {
        if (settled) return;
        settled = true;
        reject(normalizeStorageError(err, fallback));
      };
      req.onerror = () => fail(req.error, `Failed to write "${key}" to IndexedDB`);
      tx.oncomplete = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      tx.onerror = () => fail(tx.error, `IndexedDB transaction failed while saving "${key}"`);
      tx.onabort = () =>
        fail(tx.error, `IndexedDB transaction aborted while saving "${key}" (possible storage quota exceeded)`);
    });
  } catch (err) {
    if (options?.throwOnError) {
      throw normalizeStorageError(err, `Failed to persist "${key}" in IndexedDB`);
    }
    // Non-critical writes (e.g. session cache / flags) fail gracefully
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
  } catch {
    return [...STARTER_FILES];
  }
}

export async function saveVaultFile(file: WorkspaceFile): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_FILES, 'readwrite');
    tx.objectStore(STORE_FILES).put(file);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('IndexedDB vault write aborted'));
  });
}

export async function deleteVaultFile(path: string): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_FILES, 'readwrite');
    tx.objectStore(STORE_FILES).delete(path);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('IndexedDB vault delete aborted'));
  });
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
  await idbSet('knowledge_chunks', chunks, {throwOnError: true});
}

export function safeStorageGet(key: string): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function safeStorageSet(key: string, value: string): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function sanitizeGenSettings(raw: Partial<GenerationSettings> | null | undefined): GenerationSettings {
  return {
    temperature: clampNum(raw?.temperature, 0, 2, DEFAULT_GEN_SETTINGS.temperature),
    topP: clampNum(raw?.topP, 0.05, 1, DEFAULT_GEN_SETTINGS.topP),
    maxTokens: Math.round(clampNum(raw?.maxTokens, 32, 4096, DEFAULT_GEN_SETTINGS.maxTokens)),
    repetitionPenalty: clampNum(raw?.repetitionPenalty, 0.8, 2, DEFAULT_GEN_SETTINGS.repetitionPenalty),
    contextLimit: Math.round(clampNum(raw?.contextLimit, 512, 8192, DEFAULT_GEN_SETTINGS.contextLimit)),
  };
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
      const parsed = JSON.parse(raw) as Partial<WebSearchSettings>;
      const validPortals = ['auto', 'tavily', 'serper', 'brave', 'searxng', 'public-web'];
      const portal =
        typeof parsed.portal === 'string' && validPortals.includes(parsed.portal)
          ? (parsed.portal as WebSearchSettings['portal'])
          : DEFAULT_WEB_SETTINGS.portal;
      return {
        portal,
        proxyBaseUrl: typeof parsed.proxyBaseUrl === 'string' ? parsed.proxyBaseUrl.trim() : '',
        topic: parsed.topic === 'news' || parsed.topic === 'finance' ? parsed.topic : 'general',
        depth: parsed.depth === 'basic' ? 'basic' : 'advanced',
      };
    }
  } catch {
    // Fallback
  }
  return {...DEFAULT_WEB_SETTINGS};
}

export function saveWebSettings(settings: WebSearchSettings): void {
  safeStorageSet('kitta_web_settings', JSON.stringify(settings));
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
