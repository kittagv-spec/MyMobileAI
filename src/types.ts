export type TabId = 'chat' | 'models' | 'files' | 'knowledge' | 'setup';

export type MessageSourceMode = 'local-llm' | 'web-synthesis' | 'instant-tool' | 'system';

export interface WebSource {
  title: string;
  url: string;
  content: string;
  publishedAt?: string;
  provider?: string;
}

export interface KnowledgeHit {
  id: string;
  source: string;
  page?: number;
  text: string;
  score: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: string;
  mode?: MessageSourceMode;
  sources?: WebSource[];
  knowledgeRefs?: Array<{label: string; source: string}>;
  latencyMs?: number;
}

export interface ChatSession {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
}

export interface GenerationSettings {
  temperature: number;
  topP: number;
  maxTokens: number;
  repetitionPenalty: number;
  contextLimit: number;
}

export type WebSearchProviderId = 'auto' | 'tavily' | 'serper' | 'brave' | 'searxng' | 'public-web';
export type SearchBackendId = Exclude<WebSearchProviderId, 'auto'>;

export interface WebSearchProviderSettings {
  enabled: boolean;
  apiKey: string;
  endpoint: string;
}

export interface WebSearchSettings {
  /** Master switch — when false, no search executes at any entry point. */
  enabled: boolean;
  topic: 'general' | 'news' | 'finance';
  depth: 'basic' | 'advanced';
  /** 'auto' = priority fallback chain; otherwise pin a single provider. */
  provider: WebSearchProviderId;
  providers: Record<SearchBackendId, WebSearchProviderSettings>;
}

export interface ModelCatalogItem {
  id: string;
  name: string;
  vramMB?: number;
  family: string;
  tier: 'ultra-fast' | 'balanced' | 'capable' | 'catalog';
  description: string;
  modelUrl?: string;
  modelLib?: string;
}

export interface LocalModelPackage {
  folderName: string;
  modelId?: string;
  source?: string;
  error?: string;
  fileCount?: number;
}

export interface WorkspaceFile {
  path: string;
  name: string;
  content: string;
  size: number;
  updatedAt: string;
  origin: 'vault' | 'fs-handle';
  /** Android SAF lazy entry — content is read on demand via readWorkspaceFile. */
  lazy?: boolean;
}

export interface KnowledgeChunk {
  id: string;
  source: string;
  page?: number;
  text: string;
  length: number;
  indexedAt: string;
}

export interface IndexingProgress {
  active: boolean;
  current: number;
  total: number;
  label: string;
  errors: string[];
  /** Whether the knowledge index was successfully persisted to IndexedDB. */
  persisted?: boolean;
}

export interface RuntimeDiagnostics {
  platform: 'iOS' | 'Android' | 'Desktop';
  webGpuAvailable: boolean;
  webGpuInitStatus?: 'available' | 'not-available' | 'adapter-failure' | 'unavailable';
  nativeInferenceAvailable: boolean;
  gpuAdapter: string;
  secureContext: boolean;
  fsAccessSupported: boolean;
  serviceWorkerReady: boolean;
  webllmSource: string;
  storageUsedMB: number | null;
  storageQuotaMB: number | null;
  webSearchProvider: string;
}
