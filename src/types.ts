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

export interface WebSearchSettings {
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

export interface WorkspaceFile {
  path: string;
  name: string;
  content: string;
  size: number;
  updatedAt: string;
  origin: 'vault' | 'fs-handle';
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
}
