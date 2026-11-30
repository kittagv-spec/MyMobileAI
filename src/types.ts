export type TabId = 'chat' | 'models' | 'files' | 'knowledge' | 'setup';

export type MessageSourceMode = 'local-llm' | 'web-synthesis' | 'instant-tool' | 'system';

export interface WebSource {
  title: string;
  url: string;
  content: string;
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

export type WebSearchPortal =
  | 'auto'
  | 'tavily'
  | 'serper'
  | 'brave'
  | 'searxng'
  | 'public-web';

export interface WebSearchSettings {
  portal: WebSearchPortal;
  proxyBaseUrl: string;
  topic: 'general' | 'news' | 'finance';
  depth: 'basic' | 'advanced';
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

export type WorkspaceModelsDiscoveryStatus =
  | 'disconnected'
  | 'populated'
  | 'empty'
  | 'missing'
  | 'error';

export interface WorkspaceModelsDiscovery {
  status: WorkspaceModelsDiscoveryStatus;
  packages: LocalModelPackage[];
  message?: string;
}

export interface WorkspaceFile {
  path: string;
  name: string;
  content: string;
  size: number;
  updatedAt: string;
  origin: 'vault' | 'fs-handle';
  readOnly?: boolean;
  needsRead?: boolean;
}

export interface WorkspaceSubfolder {
  name: string;
  docId: string;
}

export interface KnowledgeChunk {
  id: string;
  source: string;
  page?: number;
  text: string;
  length: number;
  indexedAt: string;
}

export type IndexingStatus = 'idle' | 'running' | 'complete' | 'partial' | 'cancelled' | 'error';

export interface IndexingProgress {
  active: boolean;
  current: number;
  total: number;
  label: string;
  errors: string[];
  status?: IndexingStatus;
  discovered?: number;
  indexed?: number;
  failed?: number;
  skipped?: number;
  truncated?: boolean;
}

export interface RuntimeDiagnostics {
  platform: 'iOS' | 'Android' | 'Desktop';
  webGpuAvailable: boolean;
  gpuAdapter: string;
  secureContext: boolean;
  fsAccessSupported: boolean;
  serviceWorkerReady: boolean;
  webllmSource: string;
  storageUsedMB: number | null;
  storageQuotaMB: number | null;
  webSearchProvider: string;
  availablePortals?: string[];
}
