import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  BookOpen,
  Cpu,
  FolderOpen,
  MessageSquare,
  Settings,
  WifiOff,
} from 'lucide-react';
import {ChatView} from './components/ChatView';
import {FilesView} from './components/FilesView';
import {KnowledgeView} from './components/KnowledgeView';
import {ModelsView} from './components/ModelsView';
import appIconImg from './assets/images/kitta_mobile_ai_icon.jpg';
import {PWAInstallButton} from './components/PWAInstallButton';
import {SetupView} from './components/SetupView';
import {
  getKittaAndroidBridge,
  isRunningInsideNativeApp,
  useOnlineStatus,
} from './hooks/usePWAInstall';
import {
  answerKnowledgeInventoryQuestion,
  createChunksForDocument,
  extractTextFromFile,
  formatKnowledgeEvidence,
  isSupportedKnowledgeFile,
  searchKnowledgeIndex,
} from './lib/knowledge';
import {normalizeUnicodeText} from './lib/liteparse';
import {
  deleteVaultFile,
  loadGenSettings,
  loadKnowledgeChunks,
  loadMemoryNotes,
  loadSessions,
  loadSystemPrompt,
  loadVaultFiles,
  loadWebSettings,
  safeStorageGet,
  safeStorageSet,
  saveGenSettings,
  saveKnowledgeChunks,
  saveMemoryNotes,
  saveSessions,
  saveSystemPrompt,
  saveVaultFile,
  saveWebSettings,
} from './lib/storage';
import {
  answerLocalTimeQuestion,
  answerSimpleMathQuestion,
  buildContextMessages,
  deduplicateWebSources,
  enrichMarketFollowUpQuery,
  extractMarketEntity,
  fitEvidencePrompt,
  isCorruptedLlmOutput,
  isEnglishQuery,
  looksLikeMarketQuery,
  parseChatCommand,
} from './lib/tools';
import {
  clearModelCacheById,
  clearWebLLMBrowserCache,
  collectRuntimeDiagnostics,
  discoverLocalWorkspaceModels,
  getActiveEngine,
  getActiveModelId,
  getFullModelCatalog,
  interruptModelGeneration,
  loadModelById,
  loadWebLLMRuntime,
  runModelSanityTest,
  streamLocalCompletion,
  subscribeWebGpuDeviceLost,
  unloadModel,
} from './lib/webllm';
import type {
  ChatMessage,
  ChatSession,
  GenerationSettings,
  IndexingProgress,
  KnowledgeChunk,
  LocalModelPackage,
  ModelCatalogItem,
  RuntimeDiagnostics,
  TabId,
  WebSearchSettings,
  WebSource,
  WorkspaceFile,
  WorkspaceModelsDiscovery,
  WorkspaceSubfolder,
} from './types';

const APP_ICON_URL = appIconImg;

interface NativePickedFile {
  path: string;
  name: string;
  size: number;
  lastModified?: number;
  encoding?: 'base64' | 'utf8';
  content: string;
  supported?: boolean;
  lazy?: boolean;
}

interface NativeFolderPayload {
  purpose?: string;
  restored?: boolean;
  folderName?: string;
  treeUri?: string;
  docId?: string;
  isSubfolder?: boolean;
  rootDocId?: string;
  files?: NativePickedFile[];
  subfolders?: WorkspaceSubfolder[];
  skipped?: string[];
  skippedSubfolders?: number;
  ignoredNonDocs?: number;
  discoveredFiles?: number;
  processedFiles?: number;
  skippedFiles?: number;
  skippedByLimit?: number;
  skippedBySize?: number;
  skippedByPayloadCap?: number;
  fileLimitReached?: boolean;
  depthLimitReached?: boolean;
  payloadLimitReached?: boolean;
  maxFilesLimit?: number;
  batchId?: string;
  batchIndex?: number;
  totalBatches?: number;
  isFinal?: boolean;
  totalFilesInScan?: number;
  disconnected?: boolean;
  cancelled?: boolean;
  error?: string;
}

const MAX_BROWSER_FILES_SCAN = 200;
const MAX_BROWSER_KNOWLEDGE_FILE_BYTES = 16 * 1024 * 1024;
const MAX_BROWSER_ENTRIES_INSPECT = 5000;

function decodeBase64ToFile(base64: string, name: string): File {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new File([bytes], name);
}

function createEmptySession(): ChatSession {
  const now = new Date().toISOString();
  return {
    id: `chat-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: 'New chat',
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
}

const NAV_ITEMS: Array<{id: TabId; label: string; icon: React.ComponentType<{className?: string}>}> = [
  {id: 'chat', label: 'Chat', icon: MessageSquare},
  {id: 'models', label: 'Models', icon: Cpu},
  {id: 'files', label: 'Files', icon: FolderOpen},
  {id: 'knowledge', label: 'Knowledge', icon: BookOpen},
  {id: 'setup', label: 'Setup', icon: Settings},
];

export default function App() {
  const isOnline = useOnlineStatus();
  const [activeTab, setActiveTab] = useState<TabId>('chat');
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = safeStorageGet('kitta_theme');
    if (saved === 'dark' || saved === 'light') return saved;
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });
  const [iconFailed, setIconFailed] = useState(false);

  // Chat state
  const [sessions, setSessions] = useState<ChatSession[]>(() => [createEmptySession()]);
  const sessionsLoadedRef = useRef(false);
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [webEnabled, setWebEnabled] = useState(true);
  const [docsEnabled, setDocsEnabled] = useState(false);
  const [deepVerifyEnabled, setDeepVerifyEnabled] = useState(true);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generationStage, setGenerationStage] = useState('');
  const abortControllerRef = useRef<AbortController | null>(null);

  // Models state
  const [catalog, setCatalog] = useState<ModelCatalogItem[]>(() => getFullModelCatalog());
  const [activeModelId, setActiveModelId] = useState<string | null>(null);
  const [loadingModelId, setLoadingModelId] = useState<string | null>(null);
  const isLoadingModelRef = useRef(false);
  const [loadProgress, setLoadProgress] = useState(0);
  const [loadStatusText, setLoadStatusText] = useState('');
  const [deviceLostNotice, setDeviceLostNotice] = useState('');
  const [localPackages, setLocalPackages] = useState<LocalModelPackage[]>([]);
  const [workspaceModelsDiscovery, setWorkspaceModelsDiscovery] =
    useState<WorkspaceModelsDiscovery>({
      status: 'disconnected',
      packages: [],
    });

  // Workspace & Files state
  const [workspaceRoot, setWorkspaceRoot] = useState<FileSystemDirectoryHandle | null>(null);
  const [workspaceName, setWorkspaceName] = useState('Kitta Device Vault');
  const [workspaceMode, setWorkspaceMode] = useState<'vault' | 'fs-handle'>('vault');
  const [workspaceNotice, setWorkspaceNotice] = useState('');
  const [isConnectingFolder, setIsConnectingFolder] = useState(false);
  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [workspaceSubfolders, setWorkspaceSubfolders] = useState<WorkspaceSubfolder[]>([]);
  const [folderParentStack, setFolderParentStack] = useState<
    Array<{docId: string; name: string} | FileSystemDirectoryHandle>
  >([]);
  const currentFolderDocIdRef = useRef<string | null>(null);
  const desktopSubfolderHandlesRef = useRef<Map<string, FileSystemDirectoryHandle>>(new Map());
  const [projectAnswer, setProjectAnswer] = useState('');

  // Knowledge RAG state
  const [knowledgeChunks, setKnowledgeChunks] = useState<KnowledgeChunk[]>([]);
  const knowledgeChunksRef = useRef<KnowledgeChunk[]>([]);
  const [indexing, setIndexing] = useState<IndexingProgress>({
    active: false,
    current: 0,
    total: 0,
    label: '',
    errors: [],
    status: 'idle',
  });
  const indexCancelRef = useRef(false);
  const knowledgeBatchStateRef = useRef<{
    batchId: string;
    processed: number;
    indexed: number;
    failed: number;
    errors: string[];
  } | null>(null);

  const persistKnowledgeChunks = useCallback(async (nextChunks: KnowledgeChunk[]) => {
    await saveKnowledgeChunks(nextChunks);
    knowledgeChunksRef.current = nextChunks;
    setKnowledgeChunks(nextChunks);
  }, []);

  // Setup state
  const [systemPrompt, setSystemPrompt] = useState(() => loadSystemPrompt());
  const [memoryNotes, setMemoryNotes] = useState(() => loadMemoryNotes());
  const [genSettings, setGenSettings] = useState<GenerationSettings>(() => loadGenSettings());
  const [webSettings, setWebSettings] = useState<WebSearchSettings>(() => loadWebSettings());
  const [diagnostics, setDiagnostics] = useState<RuntimeDiagnostics | null>(null);

  // Sync Tailwind dark class on <html>
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    safeStorageSet('kitta_theme', theme);
  }, [theme]);

  const refreshDiagnostics = useCallback(async () => {
    const diag = await collectRuntimeDiagnostics();
    setDiagnostics(diag);
  }, []);

  // Recover cleanly if WebGPU loses the GPU device (e.g., thermal reset or driver recovery)
  useEffect(() => {
    return subscribeWebGpuDeviceLost((reason) => {
      setActiveModelId(null);
      setLoadingModelId(null);
      isLoadingModelRef.current = false;
      setDeviceLostNotice(
        `GPU context was lost (${reason}). The model was safely unloaded — tap Load model again to resume.`,
      );
    });
  }, []);

  // Initial bootstrap: load persisted sessions, vault files, knowledge chunks, and WebLLM catalog
  useEffect(() => {
    let mounted = true;
    (async () => {
      const [loadedSessions, loadedFiles, loadedChunks] = await Promise.all([
        loadSessions(),
        loadVaultFiles(),
        loadKnowledgeChunks(),
      ]);

      if (!mounted) return;

      if (loadedSessions.length > 0) {
        setSessions(loadedSessions);
        setActiveSessionId(loadedSessions[0].id);
      } else {
        const fresh = createEmptySession();
        setSessions([fresh]);
        setActiveSessionId(fresh.id);
      }
      sessionsLoadedRef.current = true;

      setFiles(loadedFiles);

      // Automatically seed knowledge index from starter workspace files if index is empty
      if (loadedChunks.length === 0 && loadedFiles.length > 0) {
        const seeded = loadedFiles.flatMap((f) => createChunksForDocument(f.path, f.content));
        try {
          await persistKnowledgeChunks(seeded);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          setIndexing({
            active: false,
            current: 0,
            total: loadedFiles.length,
            label: `Failed to save starter Knowledge Base: ${msg}`,
            errors: [msg],
            status: 'error',
          });
        }
      } else {
        knowledgeChunksRef.current = loadedChunks;
        setKnowledgeChunks(loadedChunks);
      }

      await loadWebLLMRuntime(null);
      if (mounted) {
        setCatalog(getFullModelCatalog());
        await refreshDiagnostics();
        getKittaAndroidBridge()?.restoreSavedFolder?.();
      }
    })();

    return () => {
      mounted = false;
    };
  }, [persistKnowledgeChunks, refreshDiagnostics]);

  // Persist sessions cleanly whenever they update (only after initial IndexedDB hydration)
  useEffect(() => {
    if (sessionsLoadedRef.current && sessions.length > 0) {
      void saveSessions(sessions);
    }
  }, [sessions]);

  const activeSession = useMemo(() => {
    return sessions.find((s) => s.id === activeSessionId) || sessions[0];
  }, [sessions, activeSessionId]);

  // Confirm before closing the web/PWA tab while active work or chat history is open
  useEffect(() => {
    if (isRunningInsideNativeApp()) return;
    const hasActiveWork =
      isGenerating ||
      indexing.active ||
      Boolean(loadingModelId) ||
      (activeSession?.messages.length ?? 0) > 0;
    if (!hasActiveWork) return;

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [activeSession?.messages.length, indexing.active, isGenerating, loadingModelId]);

  const updateActiveSessionMessages = useCallback(
    (updater: (prev: ChatMessage[]) => ChatMessage[], titleCandidate?: string) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== activeSession.id) return s;
          const nextMsgs = updater(s.messages);
          const nextTitle =
            s.title === 'New chat' && titleCandidate
              ? titleCandidate.replace(/\s+/g, ' ').slice(0, 52)
              : s.title;
          return {
            ...s,
            title: nextTitle,
            updatedAt: new Date().toISOString(),
            messages: nextMsgs,
          };
        }),
      );
    },
    [activeSession.id],
  );

  const handleStopGeneration = useCallback(() => {
    abortControllerRef.current?.abort();
    interruptModelGeneration();
    setIsGenerating(false);
    setGenerationStage('');
  }, []);

  const performWebSearch = useCallback(
    async (
      query: string,
      signal: AbortSignal,
    ): Promise<{provider: string; answer: string; results: WebSource[]}> => {
      const isMarket = looksLikeMarketQuery(query);
      const sanitizeSources = (list: unknown) =>
        deduplicateWebSources(list, {excludeWikipedia: isMarket, maxResults: 6});

      const customBase = (webSettings.proxyBaseUrl || '').trim().replace(/\/+$/, '');
      const validCustom = /^https?:\/\//i.test(customBase) ? customBase : '';
      const proxyEndpoint = validCustom
        ? `${validCustom}/api/web-search`
        : isRunningInsideNativeApp()
          ? null
          : '/api/web-search';

      let lastError: string | null = null;

      if (proxyEndpoint) {
        try {
          const res = await fetch(proxyEndpoint, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
              query,
              portal: webSettings.portal || 'auto',
              topic: isMarket ? 'finance' : webSettings.topic,
              depth: webSettings.depth,
            }),
            signal,
          });
          const ct = res.headers.get('content-type') || '';
          if (res.ok && ct.includes('application/json')) {
            const payload = (await res.json()) as {
              provider?: string;
              answer?: string;
              results?: WebSource[];
            };
            const cleanResults = sanitizeSources(payload.results);
            if (cleanResults.length > 0 || (payload.answer && !isMarket)) {
              return {
                provider: payload.provider || 'proxy',
                answer: String(payload.answer || '').trim(),
                results: cleanResults,
              };
            }
          } else {
            lastError = `Search proxy returned HTTP ${res.status}`;
          }
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') throw err;
          lastError = err instanceof Error ? err.message : String(err);
        }
      }

      // Native Android APK bridge (runs Yahoo Finance + Google News RSS + DDG/Wikipedia in Java)
      const bridge = getKittaAndroidBridge();
      if (bridge?.webSearchJson) {
        try {
          const raw = bridge.webSearchJson(query);
          const parsed = JSON.parse(raw) as {
            provider?: string;
            answer?: string;
            results?: WebSource[];
          };
          const cleanResults = sanitizeSources(parsed.results);
          const cleanAnswer = String(parsed.answer || '').trim();
          if (cleanResults.length > 0 || cleanAnswer) {
            return {
              provider: parsed.provider || 'android-public-web',
              answer: cleanAnswer,
              results: cleanResults,
            };
          }
          lastError = 'Native web search returned no results for this query.';
        } catch (err) {
          lastError = `Native web search failed: ${err instanceof Error ? err.message : String(err)}`;
        }
      }

      // Never fall back to Wikipedia for stocks, share prices, or NSE/BSE queries
      if (isMarket) {
        const entity = extractMarketEntity(query) || 'NSE India';
        return {
          provider: 'finance-links',
          answer: `Live market quote for "${entity}" could not be fetched automatically${
            lastError ? ` (${lastError})` : ''
          }. Open the official market links below to check current NSE/BSE prices.`,
          results: sanitizeSources([
            {
              title: `${entity} — NSE India Live Quote`,
              url: `https://www.nseindia.com/search?q=${encodeURIComponent(entity)}`,
              content: `Direct National Stock Exchange (NSE India) market lookup for ${entity}.`,
            },
            {
              title: `${entity} — Google Finance`,
              url: `https://www.google.com/finance/?q=${encodeURIComponent(entity + ' NSE')}`,
              content: `Live stock chart and quote on Google Finance for ${entity}.`,
            },
            {
              title: `${entity} — Yahoo Finance`,
              url: `https://finance.yahoo.com/lookup?s=${encodeURIComponent(entity)}`,
              content: `Market quote and historical data on Yahoo Finance for ${entity}.`,
            },
          ]),
        };
      }

      // Direct CORS-enabled multilingual Wikipedia fallback for general knowledge queries
      const hasKannada = /[\u0C80-\u0CFF]/.test(query);
      const hasDevanagari = /[\u0900-\u097F]/.test(query);
      const lang = hasKannada ? 'kn' : hasDevanagari ? 'hi' : 'en';
      const wikiRes = await fetch(
        `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=4&format=json&origin=*`,
        {signal},
      );
      if (!wikiRes.ok) {
        throw new Error(lastError || `Web search failed (HTTP ${wikiRes.status})`);
      }
      const wiki = (await wikiRes.json()) as {
        query?: {search?: Array<{title: string; snippet: string}>};
      };
      const hits = wiki.query?.search || [];
      const strip = (s: string) =>
        s
          .replace(/<[^>]+>/g, ' ')
          .replace(/&quot;/g, '"')
          .replace(/&amp;/g, '&')
          .replace(/\s+/g, ' ')
          .trim();

      const results = sanitizeSources(
        hits.map((h) => ({
          title: `${h.title} — Wikipedia (${lang.toUpperCase()})`,
          url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(h.title.replace(/ /g, '_'))}`,
          content: strip(h.snippet),
        })),
      );

      if (results.length === 0 && lastError) {
        throw new Error(lastError);
      }

      return {
        provider: 'public-web',
        answer: hits[0] ? `${hits[0].title}: ${strip(hits[0].snippet)}` : '',
        results,
      };
    },
    [webSettings.depth, webSettings.portal, webSettings.proxyBaseUrl, webSettings.topic],
  );

  // Main Quality-First Agentic Chat Pipeline
  const handleSendMessage = useCallback(
    async (rawInput: string) => {
      if (isGenerating) return;
      const {forceMode, cleanText} = parseChatCommand(rawInput);
      if (!cleanText) return;

      const startTime = performance.now();
      const userMsg: ChatMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        content: rawInput,
        createdAt: new Date().toISOString(),
      };

      const prevHistory = activeSession.messages;
      updateActiveSessionMessages((prev) => [...prev, userMsg], cleanText);

      // 1. Instant deterministic local tools (0ms latency, English + Kannada + Devanagari)
      if (forceMode !== 'web') {
        const instantTime = answerLocalTimeQuestion(cleanText);
        if (instantTime) {
          updateActiveSessionMessages((prev) => [
            ...prev,
            {
              id: `a-${Date.now()}`,
              role: 'assistant',
              content: instantTime,
              createdAt: new Date().toISOString(),
              mode: 'instant-tool',
              latencyMs: Math.round(performance.now() - startTime),
            },
          ]);
          return;
        }

        const instantMath = answerSimpleMathQuestion(cleanText);
        if (instantMath) {
          updateActiveSessionMessages((prev) => [
            ...prev,
            {
              id: `a-${Date.now()}`,
              role: 'assistant',
              content: instantMath,
              createdAt: new Date().toISOString(),
              mode: 'instant-tool',
              latencyMs: Math.round(performance.now() - startTime),
            },
          ]);
          return;
        }

        const instantInventory = answerKnowledgeInventoryQuestion(cleanText, knowledgeChunks, {
          docsEnabled,
          indexError: indexing.status === 'error' ? indexing.errors[0] || indexing.label : null,
        });
        if (instantInventory) {
          updateActiveSessionMessages((prev) => [
            ...prev,
            {
              id: `a-${Date.now()}`,
              role: 'assistant',
              content: instantInventory,
              createdAt: new Date().toISOString(),
              mode: 'instant-tool',
              latencyMs: Math.round(performance.now() - startTime),
            },
          ]);
          return;
        }
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;
      setIsGenerating(true);

      const assistantId = `a-${Date.now() + 1}`;
      const shouldUseWeb =
        forceMode === 'web'
          ? true
          : forceMode === 'local'
            ? false
            : webEnabled && isOnline;

      let webSources: WebSource[] = [];
      let webContext = '';
      let webDirectAnswer = '';
      let webSearchError = '';
      let knowledgeRefs: Array<{label: string; source: string}> = [];
      let knowledgeContext = '';
      let pendingAssistantId: string | null = null;
      const expectedEnglish = isEnglishQuery(cleanText);

      try {
        // Stage 1: Gather local Knowledge Base evidence when enabled
        if (docsEnabled && knowledgeChunks.length > 0) {
          setGenerationStage('Searching local Knowledge Base…');
          const hits = searchKnowledgeIndex(knowledgeChunks, cleanText, 5);
          if (hits.length > 0) {
            const formatted = formatKnowledgeEvidence(hits, knowledgeChunks);
            knowledgeContext = formatted.context;
            knowledgeRefs = formatted.refs;
          } else {
            const manifestOnly = formatKnowledgeEvidence([], knowledgeChunks);
            knowledgeContext =
              `${manifestOnly.context}\n` +
              'No excerpts in the local Knowledge Base matched this query. Do NOT invent document contents, fake filenames, or [K#] citations.';
          }
        }

        // Stage 2: Gather live Web evidence whenever Web Search is enabled (or /web forced)
        if (shouldUseWeb) {
          setGenerationStage('Searching live web sources…');
          try {
            const webQuery = enrichMarketFollowUpQuery(cleanText, prevHistory);
            const data = await performWebSearch(webQuery, controller.signal);
            if (controller.signal.aborted) return;
            webSources = data.results || [];
            webDirectAnswer = data.answer || '';
            const snippets = webSources
              .slice(0, 3)
              .map((s, idx) => `[W${idx + 1}] ${s.title}\nURL: ${s.url}\n${s.content.slice(0, 580)}`)
              .join('\n\n');
            webContext = [webDirectAnswer ? `Summary: ${webDirectAnswer}` : '', snippets]
              .filter(Boolean)
              .join('\n\n');
          } catch (webErr) {
            if (webErr instanceof Error && webErr.name === 'AbortError') throw webErr;
            webSearchError = webErr instanceof Error ? webErr.message : String(webErr);
            if (!getActiveEngine() && forceMode === 'web') {
              throw webErr;
            }
          }
        }

        const engine = getActiveEngine();

        // Fallback when no WebGPU model is loaded yet: still deliver high-value grounded output!
        if (!engine) {
          let fallbackText = '';
          if (webContext || knowledgeRefs.length > 0) {
            const blocks: string[] = [];
            if (webDirectAnswer) {
              blocks.push(webDirectAnswer);
            }
            if (webSources.length > 0) {
              blocks.push(
                '### Web Sources Retrieved\n' +
                  webSources
                    .map(
                      (s, i) =>
                        `- **[W${i + 1}] ${s.title}** — ${s.content.slice(0, 240)}${s.content.length > 240 ? '…' : ''}`,
                    )
                    .join('\n'),
              );
            }
            if (knowledgeRefs.length > 0) {
              blocks.push(
                '### Matching Local Knowledge\n' +
                  knowledgeContext.slice(0, 1400),
              );
            }
            blocks.push(
              '_Load a local WebGPU model in the **Models** tab (e.g., Qwen 2.5 3B or Gemma 2 2B) to synthesize these sources into a full Deep Quality narrative offline._',
            );
            fallbackText = blocks.join('\n\n');
          } else if (webSearchError) {
            fallbackText =
              `Live web search failed (${webSearchError}). No sources were fabricated.\n\n` +
              'Check your internet connection or search portal configuration in **Setup**, or load a local WebGPU model in **Models** for offline answers.';
          } else {
            fallbackText =
              'No on-device WebGPU model is loaded yet.\n\n' +
              '1. Open the **Models** tab and tap **Load model** (Qwen 2.5 3B or Gemma 2 2B recommended for highest English, Kannada, and Devanagari quality).\n' +
              '2. Or prefix your message with **`/web`** to run live web synthesis immediately, or toggle **Knowledge** to search your local documents.';
          }

          updateActiveSessionMessages((prev) => [
            ...prev,
            {
              id: assistantId,
              role: 'assistant',
              content: fallbackText,
              createdAt: new Date().toISOString(),
              mode: shouldUseWeb ? 'web-synthesis' : 'instant-tool',
              sources: webSources,
              knowledgeRefs,
              latencyMs: Math.round(performance.now() - startTime),
            },
          ]);
          return;
        }

        // Insert streaming assistant bubble
        pendingAssistantId = assistantId;
        updateActiveSessionMessages((prev) => [
          ...prev,
          {
            id: assistantId,
            role: 'assistant',
            content: '',
            createdAt: new Date().toISOString(),
            mode: shouldUseWeb ? 'web-synthesis' : 'local-llm',
            sources: webSources,
            knowledgeRefs,
          },
        ]);

        // Build evidence-aware prompt
        let finalUserPrompt = cleanText;
        const webErrorNote = webSearchError
          ? `WEB SEARCH STATUS: Live web search failed (${webSearchError}). State clearly that live web data could not be retrieved right now and do NOT fabricate live prices, quotes, or [W#] citations.`
          : '';
        const combinedEvidence = [
          webContext ? `CURRENT WEB EVIDENCE (cite as [W1], [W2]):\n${webContext}` : webErrorNote,
          knowledgeContext ? `LOCAL KNOWLEDGE EVIDENCE (cite as [K1], [K2]):\n${knowledgeContext}` : '',
        ]
          .filter(Boolean)
          .join('\n\n');

        if (combinedEvidence) {
          const fitted = fitEvidencePrompt({
            question: cleanText,
            evidence: combinedEvidence,
            header:
              'Use the evidence below carefully. Reply strictly in the same language as the user question. Cite [W#] or [K#] only for factual claims supported below and clearly note any gaps.\n\n',
            systemPrompt,
            memoryNotes,
            genSettings,
          });
          finalUserPrompt = fitted.text;
        }

        const messages = buildContextMessages({
          history: prevHistory,
          userText: finalUserPrompt,
          systemPrompt,
          memoryNotes,
          genSettings,
          modelId: activeModelId,
        });

        setGenerationStage(
          deepVerifyEnabled
            ? 'Stage 1/2 · Drafting structured response on-device…'
            : 'Generating response on-device…',
        );

        let corruptedDetected = false;
        const draft = await streamLocalCompletion({
          messages,
          genSettings,
          signal: controller.signal,
          onDelta: (partial) => {
            if (!corruptedDetected && isCorruptedLlmOutput(partial, {expectedEnglish})) {
              corruptedDetected = true;
              controller.abort();
              interruptModelGeneration();
              return;
            }
            if (!corruptedDetected) {
              updateActiveSessionMessages((prev) =>
                prev.map((m) => (m.id === assistantId ? {...m, content: partial} : m)),
              );
            }
          },
        });

        if (corruptedDetected || isCorruptedLlmOutput(draft, {expectedEnglish})) {
          await unloadModel();
          setActiveModelId(null);

          const blocks: string[] = [];
          if (webDirectAnswer) {
            blocks.push(webDirectAnswer);
          }
          if (webSources.length > 0) {
            blocks.push(
              '### Web Sources Retrieved\n' +
                webSources
                  .map(
                    (s, i) =>
                      `- **[W${i + 1}] ${s.title}** — ${s.content.slice(0, 240)}${s.content.length > 240 ? '…' : ''}`,
                  )
                  .join('\n'),
            );
          }
          if (knowledgeRefs.length > 0) {
            blocks.push('### Matching Local Knowledge\n' + knowledgeContext.slice(0, 1400));
          }
          blocks.push(
            '_The loaded WebGPU model produced repetitive or unstable tokens and was automatically stopped and unloaded. Switch to an **FP32 Safe (`*-q4f32_1-MLC`)** model in **Models** for clean on-device synthesis._',
          );

          const elapsed = Math.round(performance.now() - startTime);
          updateActiveSessionMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? {
                    ...m,
                    content: blocks.join('\n\n'),
                    mode: webSources.length > 0 ? 'web-synthesis' : 'instant-tool',
                    latencyMs: elapsed,
                  }
                : m,
            ),
          );
          return;
        }

        // Stage 2: Deep Quality self-verification & refinement pass (when enabled and not aborted)
        let finalOutput = draft;
        if (deepVerifyEnabled && !controller.signal.aborted && draft.trim().length > 40) {
          setGenerationStage('Stage 2/2 · Verifying accuracy, script fidelity, and clarity…');
          const reviewPrompt =
            `Review and refine the draft answer below for maximum accuracy, completeness, and clear formatting. ` +
            `Match the user's original language/script (English, Kannada, or Devanagari). Fix any errors, missing edge cases, or unclear phrasing, preserve valid [W#]/[K#] citations, and output ONLY the final improved answer.\n\n` +
            `USER QUESTION:\n${cleanText}\n\nDRAFT ANSWER:\n${draft}`;

          const refineMessages = buildContextMessages({
            history: [],
            userText: reviewPrompt,
            systemPrompt,
            memoryNotes,
            genSettings,
            modelId: activeModelId,
          });

          let stage2Corrupted = false;
          const refined = await streamLocalCompletion({
            messages: refineMessages,
            genSettings: {
              ...genSettings,
              temperature: Math.min(genSettings.temperature, 0.12),
            },
            signal: controller.signal,
            onDelta: (partial) => {
              if (!stage2Corrupted && isCorruptedLlmOutput(partial, {expectedEnglish})) {
                stage2Corrupted = true;
                controller.abort();
                interruptModelGeneration();
                return;
              }
              if (!stage2Corrupted && partial.trim().length > 10) {
                updateActiveSessionMessages((prev) =>
                  prev.map((m) => (m.id === assistantId ? {...m, content: partial} : m)),
                );
              }
            },
          });
          if (
            !stage2Corrupted &&
            !isCorruptedLlmOutput(refined, {expectedEnglish}) &&
            refined.trim().length > 20
          ) {
            finalOutput = refined;
          }
        }

        const elapsed = Math.round(performance.now() - startTime);
        updateActiveSessionMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  content:
                    finalOutput.trim() ||
                    (controller.signal.aborted
                      ? 'Generation stopped.'
                      : 'Model returned an empty response. Try running the Sanity Test in Setup.'),
                  latencyMs: elapsed,
                }
              : m,
          ),
        );
      } catch (err) {
        const isAbort = err instanceof Error && err.name === 'AbortError';
        const message = isAbort
          ? 'Generation cancelled.'
          : `Error: ${err instanceof Error ? err.message : String(err)}`;
        updateActiveSessionMessages((prev) => [
          ...prev.filter((m) => !(m.id === pendingAssistantId && !m.content.trim())),
          {
            id: `sys-${Date.now()}`,
            role: 'system',
            content: message,
            createdAt: new Date().toISOString(),
            mode: 'system',
          },
        ]);
      } finally {
        setIsGenerating(false);
        setGenerationStage('');
        abortControllerRef.current = null;
      }
    },
    [
      activeModelId,
      activeSession.messages,
      deepVerifyEnabled,
      docsEnabled,
      genSettings,
      indexing.errors,
      indexing.label,
      indexing.status,
      isGenerating,
      isOnline,
      knowledgeChunks,
      memoryNotes,
      performWebSearch,
      systemPrompt,
      updateActiveSessionMessages,
      webEnabled,
    ],
  );

  // Model loading handler (guarded against concurrent overlapping loads)
  const handleLoadModel = useCallback(
    async (modelId: string) => {
      if (isLoadingModelRef.current) return;
      isLoadingModelRef.current = true;
      setLoadingModelId(modelId);
      setLoadProgress(0.02);
      setLoadStatusText('Preparing WebGPU engine…');
      try {
        const resolvedId = await loadModelById(
          modelId,
          genSettings.contextLimit,
          (progress, text) => {
            setLoadProgress(progress);
            setLoadStatusText(text);
          },
          workspaceRoot,
        );
        setActiveModelId(resolvedId);
        setCatalog(getFullModelCatalog());
        await refreshDiagnostics();
      } catch (err) {
        // Reconcile React model state with actual runtime state (previous model may have been unloaded)
        setActiveModelId(getActiveModelId());
        setLoadStatusText(
          `Load failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        isLoadingModelRef.current = false;
        setLoadingModelId(null);
      }
    },
    [genSettings.contextLimit, refreshDiagnostics, workspaceRoot],
  );

  const handleUnloadModel = useCallback(async () => {
    await unloadModel();
    setActiveModelId(null);
    setLoadStatusText('');
  }, []);

  const handleClearModelCacheById = useCallback(async (modelId: string) => {
    const removed = await clearModelCacheById(modelId);
    setActiveModelId(getActiveModelId());
    return removed;
  }, []);

  const refreshWorkspaceModelsDiscovery = useCallback(
    async (
      rootOverride?: FileSystemDirectoryHandle | null,
      connectedOverride?: boolean,
    ) => {
      const targetRoot = rootOverride !== undefined ? rootOverride : workspaceRoot;
      const isConnected =
        connectedOverride !== undefined ? connectedOverride : workspaceMode === 'fs-handle';
      const discovery = await discoverLocalWorkspaceModels(
        targetRoot,
        getKittaAndroidBridge(),
        isConnected,
      );
      setWorkspaceModelsDiscovery(discovery);
      setLocalPackages(discovery.packages);
    },
    [workspaceMode, workspaceRoot],
  );

  const handleRefreshLocalModels = useCallback(async () => {
    await refreshWorkspaceModelsDiscovery();
  }, [refreshWorkspaceModelsDiscovery]);

  // Receive Android SAF folder selection results (ACTION_OPEN_DOCUMENT_TREE) via reliable queue-and-pull bridge
  useEffect(() => {
    const win = window as unknown as {
      __kittaOnFolderPicked?: (jsonPayload: string) => void;
      __kittaOnFolderReady?: () => void;
    };

    const extractNativeFileText = async (
      name: string,
      encoding: 'base64' | 'utf8' | undefined,
      rawContent: string,
    ): Promise<string> => {
      const lower = name.toLowerCase();
      if (encoding === 'base64') {
        return extractTextFromFile(decodeBase64ToFile(rawContent, name));
      }
      if (lower.endsWith('.html') || lower.endsWith('.htm')) {
        return extractTextFromFile(new File([rawContent], name, {type: 'text/html'}));
      }
      return normalizeUnicodeText(rawContent);
    };

    const processFolderPayload = (jsonPayload: string) => {
      void (async () => {
        try {
          const payload = JSON.parse(jsonPayload) as NativeFolderPayload;
          if (payload.disconnected) {
            setWorkspaceRoot(null);
            currentFolderDocIdRef.current = null;
            desktopSubfolderHandlesRef.current.clear();
            setFolderParentStack([]);
            setWorkspaceSubfolders([]);
            setWorkspaceMode('vault');
            setWorkspaceName('Kitta Device Vault');
            setWorkspaceNotice('');
            setLocalPackages([]);
            setWorkspaceModelsDiscovery({status: 'disconnected', packages: []});
            setFiles(await loadVaultFiles());
            return;
          }

          if (payload.cancelled) {
            if (payload.purpose !== 'knowledge') {
              setIsConnectingFolder(false);
            }
            return;
          }

          if (payload.error) {
            if (payload.purpose === 'knowledge') {
              setIndexing({
                active: false,
                current: 0,
                total: 0,
                label: 'Folder selection failed',
                errors: [payload.error],
                status: 'error',
              });
            } else {
              setIsConnectingFolder(false);
              setWorkspaceNotice(payload.error);
            }
            return;
          }

          const pickedFiles = payload.files || [];
          const folderTitle = payload.folderName || 'Connected Folder';
          const skippedReasons = payload.skipped || [];
          const ignoredNonDocs = payload.ignoredNonDocs || 0;
          const discoveredFiles = payload.discoveredFiles ?? pickedFiles.length;
          const fileLimitReached = Boolean(payload.fileLimitReached);
          const depthLimitReached = Boolean(payload.depthLimitReached);
          const payloadLimitReached = Boolean(payload.payloadLimitReached);
          const maxFilesLimit = payload.maxFilesLimit || MAX_BROWSER_FILES_SCAN;
          const skippedByLimit = payload.skippedByLimit || 0;
          const skippedSubfolders = payload.skippedSubfolders || 0;
          const skippedCount =
            (payload.skippedByLimit || 0) +
            (payload.skippedBySize || 0) +
            (payload.skippedByPayloadCap || 0) +
            ignoredNonDocs;

          if (payload.purpose === 'knowledge') {
            const batchId = payload.batchId || `single-${Date.now()}`;
            const isFirstBatch = !payload.batchIndex || payload.batchIndex === 0;
            const isFinalBatch = payload.isFinal !== false;
            const totalInScan = payload.totalFilesInScan ?? pickedFiles.length;

            if (isFirstBatch) {
              indexCancelRef.current = false;
              knowledgeBatchStateRef.current = {
                batchId,
                processed: 0,
                indexed: 0,
                failed: 0,
                errors: [],
              };
            }

            if (
              !knowledgeBatchStateRef.current ||
              knowledgeBatchStateRef.current.batchId !== batchId
            ) {
              knowledgeBatchStateRef.current = {
                batchId,
                processed: 0,
                indexed: 0,
                failed: 0,
                errors: [],
              };
            }

            const batchState = knowledgeBatchStateRef.current;
            if (skippedReasons.length > 0) {
              batchState.errors.push(...skippedReasons);
            }

            const newChunksBySource = new Map<string, KnowledgeChunk[]>();

            if (isFirstBatch) {
              setIndexing({
                active: true,
                current: 0,
                total: totalInScan,
                label: payload.restored
                  ? `Restoring Knowledge folder "${folderTitle}"…`
                  : `Indexing folder "${folderTitle}"…`,
                errors: [],
                status: 'running',
                discovered: discoveredFiles,
              });
            }

            for (let i = 0; i < pickedFiles.length; i++) {
              if (indexCancelRef.current) break;
              const item = pickedFiles[i];
              batchState.processed++;
              setIndexing({
                active: true,
                current: batchState.processed,
                total: totalInScan,
                label: `Indexing ${item.path}`,
                errors: [...batchState.errors],
                status: 'running',
                discovered: discoveredFiles,
                indexed: batchState.indexed,
                failed: batchState.failed,
                skipped: skippedCount,
              });
              try {
                const text = await extractNativeFileText(item.name, item.encoding, item.content);
                if (!text.trim()) {
                  batchState.failed++;
                  batchState.errors.push(`${item.path}: Empty or unreadable text`);
                  continue;
                }
                newChunksBySource.set(item.path, createChunksForDocument(item.path, text));
                batchState.indexed++;
              } catch (err) {
                batchState.failed++;
                batchState.errors.push(
                  `${item.path}: ${err instanceof Error ? err.message : String(err)}`,
                );
              }
            }

            if (newChunksBySource.size > 0 || isFinalBatch) {
              const prevChunks = knowledgeChunksRef.current;
              const remaining = prevChunks.filter((c) => !newChunksBySource.has(c.source));
              const added = [...newChunksBySource.values()].flat();
              const merged = [...remaining, ...added];

              try {
                await persistKnowledgeChunks(merged);
              } catch (storageErr) {
                const errMsg = `Storage write failed: ${
                  storageErr instanceof Error ? storageErr.message : String(storageErr)
                }`;
                setIndexing({
                  active: false,
                  current: batchState.processed,
                  total: totalInScan,
                  label: `Failed to save Knowledge Base for "${folderTitle}"`,
                  errors: [errMsg, ...batchState.errors],
                  status: 'error',
                  discovered: discoveredFiles,
                  indexed: batchState.indexed,
                  failed: batchState.failed,
                  skipped: skippedCount,
                  truncated: fileLimitReached || depthLimitReached || payloadLimitReached,
                });
                knowledgeBatchStateRef.current = null;
                return;
              }
            }

            if (!isFinalBatch && !indexCancelRef.current) {
              return;
            }

            const wasCancelled = indexCancelRef.current;
            const truncated = fileLimitReached || depthLimitReached || payloadLimitReached;
            const notes: string[] = [];
            if (fileLimitReached) {
              notes.push(`truncated at ${maxFilesLimit}-file limit (${skippedByLimit} skipped)`);
            }
            if (depthLimitReached && skippedSubfolders > 0) {
              notes.push(`${skippedSubfolders} subfolder${skippedSubfolders === 1 ? '' : 's'} not descended`);
            }
            if (payloadLimitReached) {
              notes.push('24 MB payload cap reached');
            }
            if (ignoredNonDocs > 0) {
              notes.push(`${ignoredNonDocs} non-document file${ignoredNonDocs === 1 ? '' : 's'} ignored`);
            }
            const noteSuffix = notes.length > 0 ? ` (${notes.join('; ')})` : '';
            const status = wasCancelled
              ? 'cancelled'
              : truncated || batchState.failed > 0 || batchState.errors.length > 0
                ? 'partial'
                : 'complete';

            setIndexing({
              active: false,
              current: batchState.processed,
              total: totalInScan,
              label: wasCancelled
                ? `Indexing cancelled for "${folderTitle}" — processed ${batchState.processed} of ${totalInScan} (${batchState.indexed} saved)`
                : truncated
                  ? `Partially indexed "${folderTitle}"${noteSuffix}`
                  : `${payload.restored ? 'Restored' : 'Indexed'} folder "${folderTitle}"${noteSuffix}`,
              errors: [...batchState.errors],
              status,
              discovered: discoveredFiles,
              indexed: batchState.indexed,
              failed: batchState.failed,
              skipped: skippedCount,
              truncated,
            });
            knowledgeBatchStateRef.current = null;
            return;
          }

          // Workspace folder mode: list direct files and single-level subfolders of chosen folder
          setWorkspaceRoot(null);
          desktopSubfolderHandlesRef.current.clear();
          currentFolderDocIdRef.current = payload.docId || payload.rootDocId || null;
          if (!payload.isSubfolder) {
            setFolderParentStack([]);
          }
          setWorkspaceName(folderTitle);
          setWorkspaceMode('fs-handle');

          const subs = (payload.subfolders || [])
            .slice()
            .sort((a, b) => a.name.localeCompare(b.name));
          setWorkspaceSubfolders(subs);

          const converted: WorkspaceFile[] = [];
          for (const item of pickedFiles) {
            const sizeKB = Math.max(1, Math.round((item.size || 0) / 1024));
            const updatedAt = new Date(item.lastModified || Date.now()).toISOString();

            if (item.supported === false) {
              converted.push({
                path: item.path,
                name: item.name,
                content: `Binary or large file (${sizeKB} KB) — text preview and editing are unavailable for this format.`,
                size: item.size || 0,
                updatedAt,
                origin: 'fs-handle',
                readOnly: true,
              });
              continue;
            }

            if (item.lazy) {
              converted.push({
                path: item.path,
                name: item.name,
                content: '',
                size: item.size || 0,
                updatedAt,
                origin: 'fs-handle',
                needsRead: true,
              });
              continue;
            }

            try {
              const text =
                item.encoding === 'base64'
                  ? `Binary document (${sizeKB} KB) — use the Knowledge tab to extract and search this document with LiteParse.`
                  : normalizeUnicodeText(item.content);
              converted.push({
                path: item.path,
                name: item.name,
                content: text,
                size: item.size || 0,
                updatedAt,
                origin: 'fs-handle',
                readOnly: item.encoding === 'base64',
              });
            } catch {
              converted.push({
                path: item.path,
                name: item.name,
                content: `Unable to read file preview for ${item.name} (${sizeKB} KB).`,
                size: item.size || 0,
                updatedAt,
                origin: 'fs-handle',
                readOnly: true,
              });
            }
          }

          converted.sort((a, b) => a.path.localeCompare(b.path));
          setFiles(converted);

          const truncationNote = fileLimitReached
            ? ` Scan limit reached: showing ${converted.length} of ${discoveredFiles} direct files (${skippedByLimit} skipped).`
            : '';

          if (converted.length === 0) {
            if (skippedReasons.length > 0) {
              setWorkspaceNotice(skippedReasons.join(' · '));
            } else if (subs.length > 0) {
              setWorkspaceNotice(
                `Folder "${folderTitle}" has 0 direct files and ${subs.length} subfolder${subs.length === 1 ? '' : 's'}. Tap a subfolder to open it.`,
              );
            } else {
              setWorkspaceNotice(`Folder "${folderTitle}" contains 0 files.`);
            }
          } else if (subs.length > 0 || fileLimitReached) {
            setWorkspaceNotice(
              `Showing ${converted.length} direct file${converted.length === 1 ? '' : 's'}${
                subs.length > 0 ? ` and ${subs.length} subfolder${subs.length === 1 ? '' : 's'}` : ''
              } in "${folderTitle}".${truncationNote}`,
            );
          } else {
            setWorkspaceNotice('');
          }

          // Automatically discover Workspace models/ subfolders on Android SAF connect/restore
          if (!payload.isSubfolder) {
            void refreshWorkspaceModelsDiscovery(null, true);
          }
        } catch (err) {
          setWorkspaceNotice(
            `Could not read selected folder: ${err instanceof Error ? err.message : String(err)}`,
          );
        } finally {
          setIsConnectingFolder(false);
        }
      })();
    };

    const drainPendingFolder = () => {
      const bridge = getKittaAndroidBridge();
      if (!bridge?.takePendingFolderResult) return;
      for (let i = 0; i < 20; i++) {
        const json = bridge.takePendingFolderResult();
        if (!json) break;
        processFolderPayload(json);
      }
    };

    win.__kittaOnFolderPicked = processFolderPayload;
    win.__kittaOnFolderReady = drainPendingFolder;

    // Drain immediately on mount and whenever WebView regains focus after Android picker closes
    drainPendingFolder();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') drainPendingFolder();
    };
    window.addEventListener('focus', drainPendingFolder);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      delete win.__kittaOnFolderPicked;
      delete win.__kittaOnFolderReady;
      window.removeEventListener('focus', drainPendingFolder);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [persistKnowledgeChunks, refreshWorkspaceModelsDiscovery]);

  const handleReadWorkspaceFile = useCallback(async (path: string): Promise<string> => {
    const bridge = getKittaAndroidBridge();
    if (!bridge?.readFolderFile) return '';
    try {
      const raw = bridge.readFolderFile(path);
      const parsed = JSON.parse(raw) as {
        encoding?: 'base64' | 'utf8';
        content?: string;
        size?: number;
        error?: string;
      };
      if (parsed.error) {
        const msg = `Unable to read ${path}: ${parsed.error}`;
        setFiles((prev) =>
          prev.map((f) =>
            f.path === path ? {...f, content: msg, needsRead: false, readOnly: true} : f,
          ),
        );
        return msg;
      }

      const sizeKB = Math.max(1, Math.round((parsed.size || 0) / 1024));
      let text = '';
      if (parsed.encoding === 'base64') {
        text = `Binary document (${sizeKB} KB) — use the Knowledge tab to extract and search this document with LiteParse.`;
      } else {
        text = normalizeUnicodeText(parsed.content || '');
      }

      setFiles((prev) =>
        prev.map((f) =>
          f.path === path
            ? {
                ...f,
                content: text,
                size: parsed.size ?? f.size,
                needsRead: false,
                readOnly: parsed.encoding === 'base64',
              }
            : f,
        ),
      );
      return text;
    } catch (err) {
      const msg = `Unable to read ${path}: ${err instanceof Error ? err.message : String(err)}`;
      setFiles((prev) =>
        prev.map((f) =>
          f.path === path ? {...f, content: msg, needsRead: false, readOnly: true} : f,
        ),
      );
      return msg;
    }
  }, []);

  // Reads ONLY direct files and direct subfolder names inside one folder (never descends automatically)
  const scanDesktopDirectorySingleLevel = useCallback(async (dir: FileSystemDirectoryHandle) => {
    setIsConnectingFolder(true);
    try {
      setWorkspaceRoot(dir);
      currentFolderDocIdRef.current = null;
      const folderTitle = dir.name || 'Connected Folder';
      setWorkspaceName(folderTitle);
      setWorkspaceMode('fs-handle');

      const collected: WorkspaceFile[] = [];
      const subs: WorkspaceSubfolder[] = [];
      const subMap = new Map<string, FileSystemDirectoryHandle>();
      let discoveredFiles = 0;
      let skippedByLimit = 0;
      let inspected = 0;

      const iter = (
        dir as unknown as {entries: () => AsyncIterable<[string, FileSystemHandle]>}
      ).entries();
      for await (const [name, entry] of iter) {
        if (inspected >= MAX_BROWSER_ENTRIES_INSPECT) break;
        inspected++;
        if (name.startsWith('.')) continue;
        if (entry.kind !== 'file') {
          subs.push({name, docId: name});
          subMap.set(name, entry as FileSystemDirectoryHandle);
          continue;
        }
        discoveredFiles++;
        if (collected.length >= MAX_BROWSER_FILES_SCAN) {
          skippedByLimit++;
          continue;
        }
        try {
          const f = await (entry as FileSystemFileHandle).getFile();
          const sizeKB = Math.max(1, Math.round(f.size / 1024));
          const isOfficeDoc = /\.(pdf|docx|xlsx|pptx)$/i.test(name);
          if (isOfficeDoc || !isSupportedKnowledgeFile(name) || f.size > 4 * 1024 * 1024) {
            collected.push({
              path: name,
              name,
              content: isOfficeDoc
                ? `Binary document (${sizeKB} KB) — use the Knowledge tab to extract and search this document with LiteParse.`
                : `Binary or large file (${sizeKB} KB) — text preview and editing are unavailable for this format.`,
              size: f.size,
              updatedAt: new Date(f.lastModified).toISOString(),
              origin: 'fs-handle',
              readOnly: true,
            });
            continue;
          }
          const text = normalizeUnicodeText(await f.text());
          collected.push({
            path: name,
            name,
            content: text,
            size: f.size,
            updatedAt: new Date(f.lastModified).toISOString(),
            origin: 'fs-handle',
          });
        } catch {
          collected.push({
            path: name,
            name,
            content: `Unable to read file preview for ${name}.`,
            size: 0,
            updatedAt: new Date().toISOString(),
            origin: 'fs-handle',
            readOnly: true,
          });
        }
      }

      const fileLimitReached = skippedByLimit > 0;
      const truncationNote = fileLimitReached
        ? ` Scan limit reached: showing ${collected.length} of ${discoveredFiles} direct files (${skippedByLimit} skipped).`
        : '';

      desktopSubfolderHandlesRef.current = subMap;
      subs.sort((a, b) => a.name.localeCompare(b.name));
      setWorkspaceSubfolders(subs);
      setFiles(collected.sort((a, b) => a.path.localeCompare(b.path)));
      if (collected.length === 0) {
        setWorkspaceNotice(
          subs.length > 0
            ? `Folder "${folderTitle}" has 0 direct files and ${subs.length} subfolder${subs.length === 1 ? '' : 's'}. Tap a subfolder to open it.`
            : `Folder "${folderTitle}" contains 0 files.`,
        );
      } else if (subs.length > 0 || fileLimitReached) {
        setWorkspaceNotice(
          `Showing ${collected.length} direct file${collected.length === 1 ? '' : 's'}${
            subs.length > 0 ? ` and ${subs.length} subfolder${subs.length === 1 ? '' : 's'}` : ''
          } in "${folderTitle}".${truncationNote}`,
        );
      } else {
        setWorkspaceNotice('');
      }
      const discovery = await discoverLocalWorkspaceModels(dir, null, true);
      setWorkspaceModelsDiscovery(discovery);
      setLocalPackages(discovery.packages);
    } finally {
      setIsConnectingFolder(false);
    }
  }, []);

  // Files & Workspace handlers (Strictly single-folder-at-a-time navigation)
  const handleConnectFolder = useCallback(async () => {
    setWorkspaceNotice('');
    const bridge = getKittaAndroidBridge();
    if (bridge?.pickFolder) {
      setIsConnectingFolder(true);
      bridge.pickFolder('workspace');
      return;
    }

    const picker = (window as unknown as {showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle>})
      .showDirectoryPicker;
    if (!picker) {
      setWorkspaceNotice(
        'Folder selection requires the Kitta Android app or Desktop Chrome/Edge. Use "Import files" in this browser.',
      );
      return;
    }

    try {
      const dir = await picker();
      setFolderParentStack([]);
      await scanDesktopDirectorySingleLevel(dir);
    } catch {
      // User cancelled picker
    }
  }, [scanDesktopDirectorySingleLevel]);

  const handleOpenSubfolder = useCallback(
    async (sub: WorkspaceSubfolder) => {
      const bridge = getKittaAndroidBridge();
      if (bridge?.openSubfolder && currentFolderDocIdRef.current) {
        const parentDocId = currentFolderDocIdRef.current;
        setFolderParentStack((prev) => [...prev, {docId: parentDocId, name: workspaceName}]);
        setIsConnectingFolder(true);
        bridge.openSubfolder(sub.docId);
        return;
      }

      const desktopDir = desktopSubfolderHandlesRef.current.get(sub.docId);
      if (desktopDir && workspaceRoot) {
        setFolderParentStack((prev) => [...prev, workspaceRoot]);
        await scanDesktopDirectorySingleLevel(desktopDir);
      }
    },
    [scanDesktopDirectorySingleLevel, workspaceName, workspaceRoot],
  );

  const handleNavigateFolderUp = useCallback(async () => {
    if (folderParentStack.length === 0) return;
    const parent = folderParentStack[folderParentStack.length - 1];
    setFolderParentStack((prev) => prev.slice(0, -1));

    const bridge = getKittaAndroidBridge();
    if ('docId' in parent && bridge?.openSubfolder) {
      setIsConnectingFolder(true);
      bridge.openSubfolder(parent.docId);
      return;
    }

    if (!('docId' in parent)) {
      await scanDesktopDirectorySingleLevel(parent);
    }
  }, [folderParentStack, scanDesktopDirectorySingleLevel]);

  const handleDisconnectFolder = useCallback(async () => {
    const bridge = getKittaAndroidBridge();
    setWorkspaceRoot(null);
    currentFolderDocIdRef.current = null;
    desktopSubfolderHandlesRef.current.clear();
    setFolderParentStack([]);
    setWorkspaceSubfolders([]);
    setWorkspaceMode('vault');
    setWorkspaceName('Kitta Device Vault');
    setWorkspaceNotice('');
    setLocalPackages([]);
    setWorkspaceModelsDiscovery({status: 'disconnected', packages: []});
    bridge?.disconnectFolder?.();
    setFiles(await loadVaultFiles());
  }, []);

  const handleImportWorkspaceFiles = useCallback(
    async (fileList: FileList) => {
      const imported: WorkspaceFile[] = [];
      const writeToConnectedRoot = workspaceMode === 'fs-handle' && Boolean(workspaceRoot);

      for (const file of Array.from(fileList)) {
        if (!isSupportedKnowledgeFile(file.name) || /\.(pdf|docx|xlsx|pptx)$/i.test(file.name)) continue;
        try {
          const text = normalizeUnicodeText(await file.text());
          const relPath =
            (file as File & {webkitRelativePath?: string}).webkitRelativePath || file.name;
          let savedToFs = false;

          if (writeToConnectedRoot && workspaceRoot) {
            try {
              const fh = await workspaceRoot.getFileHandle(file.name, {create: true});
              const writable = await (fh as FileSystemFileHandle & {
                createWritable: () => Promise<{write: (s: string) => Promise<void>; close: () => Promise<void>}>;
              }).createWritable();
              await writable.write(text);
              await writable.close();
              savedToFs = true;
            } catch {
              savedToFs = false;
            }
          }

          const entry: WorkspaceFile = {
            path: savedToFs ? file.name : relPath,
            name: file.name,
            content: text,
            size: file.size,
            updatedAt: new Date().toISOString(),
            origin: savedToFs ? 'fs-handle' : 'vault',
          };
          if (!savedToFs) {
            await saveVaultFile(entry);
          }
          imported.push(entry);
        } catch {
          // Skip unreadable
        }
      }

      if (imported.length > 0) {
        if (writeToConnectedRoot && imported.every((item) => item.origin === 'fs-handle')) {
          setFiles((prev) => {
            const byPath = new Map(prev.map((f) => [f.path, f]));
            for (const item of imported) byPath.set(item.path, item);
            return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
          });
        } else {
          if (workspaceMode === 'fs-handle') {
            setWorkspaceRoot(null);
            currentFolderDocIdRef.current = null;
            desktopSubfolderHandlesRef.current.clear();
            setFolderParentStack([]);
            setWorkspaceSubfolders([]);
            setWorkspaceMode('vault');
            setWorkspaceName('Kitta Device Vault');
            setWorkspaceNotice(
              'Switched to Kitta Device Vault to display newly imported files.',
            );
          }
          const updated = await loadVaultFiles();
          setFiles(updated);
        }
      }
    },
    [workspaceMode, workspaceRoot],
  );

  const handleCreateFile = useCallback(
    async (path: string, content: string) => {
      const name = path.split('/').pop() || path;
      let savedToFs = false;

      if (workspaceMode === 'fs-handle' && workspaceRoot) {
        try {
          const parts = path.split('/').filter(Boolean);
          let cur: FileSystemDirectoryHandle = workspaceRoot;
          for (let i = 0; i < parts.length - 1; i++) {
            cur = await cur.getDirectoryHandle(parts[i], {create: true});
          }
          const fh = await cur.getFileHandle(parts[parts.length - 1], {create: true});
          const writable = await (fh as FileSystemFileHandle & {
            createWritable: () => Promise<{write: (s: string) => Promise<void>; close: () => Promise<void>}>;
          }).createWritable();
          await writable.write(content);
          await writable.close();
          savedToFs = true;
        } catch {
          savedToFs = false;
        }
      }

      const entry: WorkspaceFile = {
        path,
        name,
        content,
        size: new Blob([content]).size,
        updatedAt: new Date().toISOString(),
        origin: savedToFs ? 'fs-handle' : 'vault',
      };

      if (savedToFs) {
        setFiles((prev) => {
          const byPath = new Map(prev.map((f) => [f.path, f]));
          byPath.set(entry.path, entry);
          return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
        });
        return;
      }

      await saveVaultFile(entry);
      if (workspaceMode === 'fs-handle') {
        setWorkspaceRoot(null);
        currentFolderDocIdRef.current = null;
        desktopSubfolderHandlesRef.current.clear();
        setFolderParentStack([]);
        setWorkspaceSubfolders([]);
        setWorkspaceMode('vault');
        setWorkspaceName('Kitta Device Vault');
        setWorkspaceNotice(`Created "${name}" in Kitta Device Vault.`);
      }
      const updated = await loadVaultFiles();
      setFiles(updated);
    },
    [workspaceMode, workspaceRoot],
  );

  const handleSaveFile = useCallback(
    async (path: string, content: string) => {
      const existing = files.find((f) => f.path === path);
      const bridge = getKittaAndroidBridge();
      let savedToDisk = false;

      if (existing?.origin === 'fs-handle' && bridge?.saveFile) {
        try {
          savedToDisk = Boolean(bridge.saveFile(path, content));
        } catch {
          savedToDisk = false;
        }
      } else if (existing?.origin === 'fs-handle' && workspaceRoot) {
        try {
          const parts = path.split('/').filter(Boolean);
          let cur: FileSystemDirectoryHandle = workspaceRoot;
          for (let i = 0; i < parts.length - 1; i++) {
            cur = await cur.getDirectoryHandle(parts[i], {create: true});
          }
          const fh = await cur.getFileHandle(parts[parts.length - 1], {create: true});
          const writable = await (fh as FileSystemFileHandle & {
            createWritable: () => Promise<{write: (s: string) => Promise<void>; close: () => Promise<void>}>;
          }).createWritable();
          await writable.write(content);
          await writable.close();
          savedToDisk = true;
        } catch {
          savedToDisk = false;
        }
      }

      const resolvedOrigin: WorkspaceFile['origin'] =
        existing?.origin === 'fs-handle' && savedToDisk ? 'fs-handle' : 'vault';

      const updatedFile: WorkspaceFile = {
        path,
        name: path.split('/').pop() || path,
        content,
        size: new Blob([content]).size,
        updatedAt: new Date().toISOString(),
        origin: resolvedOrigin,
      };
      if (resolvedOrigin === 'vault') {
        await saveVaultFile(updatedFile);
        if (existing?.origin === 'fs-handle' && !savedToDisk) {
          setWorkspaceNotice(
            `Could not write "${updatedFile.name}" directly to the device folder; saved a local copy in Device Vault instead.`,
          );
        }
      }
      setFiles((prev) => prev.map((f) => (f.path === path ? updatedFile : f)));

      // Update Knowledge Base chunks only if this file is already indexed in Knowledge Search
      const currentChunks = knowledgeChunksRef.current;
      if (currentChunks.some((c) => c.source === path)) {
        const filtered = currentChunks.filter((c) => c.source !== path);
        const next = [...filtered, ...createChunksForDocument(path, content)];
        try {
          await persistKnowledgeChunks(next);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          setIndexing({
            active: false,
            current: 0,
            total: 1,
            label: `Saved file, but failed to update Knowledge Base index: ${msg}`,
            errors: [msg],
            status: 'error',
          });
        }
      }
    },
    [files, persistKnowledgeChunks, workspaceRoot],
  );

  const handleDeleteFile = useCallback(
    async (path: string) => {
      await deleteVaultFile(path);
      setFiles((prev) => prev.filter((f) => f.path !== path));

      const currentChunks = knowledgeChunksRef.current;
      if (currentChunks.some((c) => c.source === path)) {
        const next = currentChunks.filter((c) => c.source !== path);
        try {
          await persistKnowledgeChunks(next);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          setIndexing({
            active: false,
            current: 0,
            total: 0,
            label: `Deleted file, but failed to prune Knowledge Base index: ${msg}`,
            errors: [msg],
            status: 'error',
          });
        }
      }
    },
    [persistKnowledgeChunks],
  );

  // Project AI grounded Q&A
  const handleAskProject = useCallback(
    async (question: string, activeFile: WorkspaceFile | null) => {
      if (isGenerating) return;
      const hits = searchKnowledgeIndex(knowledgeChunks, question, 6);
      const {context: ragContext, refs} = formatKnowledgeEvidence(hits, knowledgeChunks);

      const engine = getActiveEngine();
      if (!engine) {
        if (hits.length > 0) {
          setProjectAnswer(
            `### Local Matches Found (Load a WebGPU model for full synthesis)\n\n` +
              hits
                .map((h, i) => `**[K${i + 1}] ${h.source}** (Score ${h.score})\n${h.text.slice(0, 420)}`)
                .join('\n\n'),
          );
        } else {
          setProjectAnswer(
            'Load a local WebGPU model in the **Models** tab to analyze this file with Project AI.',
          );
        }
        return;
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;
      setIsGenerating(true);
      setProjectAnswer('');

      try {
        const selectedBlock = activeFile
          ? `ACTIVE FILE (${activeFile.path}):\n${activeFile.content.slice(0, 8000)}`
          : '';
        const evidence = [selectedBlock, ragContext].filter(Boolean).join('\n\n');
        const fitted = fitEvidencePrompt({
          question,
          evidence,
          header:
            'You are Kitta Project AI. Answer accurately using the active file and local knowledge excerpts. Cite [K1], [K2] when referencing knowledge chunks. Never invent files or APIs.\n\n',
          systemPrompt,
          memoryNotes,
          genSettings,
        });

        const messages = buildContextMessages({
          history: [],
          userText: fitted.text,
          systemPrompt,
          memoryNotes,
          genSettings,
          modelId: activeModelId,
        });

        const result = await streamLocalCompletion({
          messages,
          genSettings,
          signal: controller.signal,
          onDelta: (partial) => setProjectAnswer(partial),
        });

        if (refs.length > 0 && result.trim()) {
          const footer =
            '\n\n**Sources:** ' + refs.map((r) => `[${r.label}] ${r.source}`).join(' · ');
          setProjectAnswer(result + footer);
        }
      } catch (err) {
        setProjectAnswer(
          `Project AI error: ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        setIsGenerating(false);
        abortControllerRef.current = null;
      }
    },
    [activeModelId, genSettings, isGenerating, knowledgeChunks, memoryNotes, systemPrompt],
  );

  // Knowledge Base indexing (LiteParse Kannada/Devanagari/English)
  const handleImportKnowledgeFiles = useCallback(
    async (fileList: FileList) => {
      const list = Array.from(fileList);
      if (!list.length) return;
      indexCancelRef.current = false;

      const errors: string[] = [];
      const newChunksBySource = new Map<string, KnowledgeChunk[]>();
      let processed = 0;
      let indexedCount = 0;
      let failedCount = 0;
      let skippedCount = 0;

      setIndexing({
        active: true,
        current: 0,
        total: list.length,
        label: 'Parsing documents with LiteParse…',
        errors: [],
        status: 'running',
        discovered: list.length,
      });

      for (let i = 0; i < list.length; i++) {
        if (indexCancelRef.current) break;
        const file = list[i];
        const rel = (file as File & {webkitRelativePath?: string}).webkitRelativePath || file.name;
        processed++;
        setIndexing({
          active: true,
          current: processed,
          total: list.length,
          label: `Indexing ${rel}`,
          errors: [...errors],
          status: 'running',
          discovered: list.length,
          indexed: indexedCount,
          failed: failedCount,
          skipped: skippedCount,
        });

        if (!isSupportedKnowledgeFile(file.name)) {
          skippedCount++;
          errors.push(`${rel}: Unsupported format`);
          continue;
        }
        if (file.size > MAX_BROWSER_KNOWLEDGE_FILE_BYTES) {
          skippedCount++;
          errors.push(`${rel}: Exceeds 16 MB limit`);
          continue;
        }

        try {
          const text = await extractTextFromFile(file);
          if (!text.trim()) {
            failedCount++;
            errors.push(`${rel}: Empty or unreadable text`);
            continue;
          }
          newChunksBySource.set(rel, createChunksForDocument(rel, text));
          indexedCount++;
        } catch (err) {
          failedCount++;
          errors.push(`${rel}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      const prevChunks = knowledgeChunksRef.current;
      const remaining = prevChunks.filter((c) => !newChunksBySource.has(c.source));
      const added = [...newChunksBySource.values()].flat();
      const merged = [...remaining, ...added];

      try {
        await persistKnowledgeChunks(merged);
      } catch (storageErr) {
        const errMsg = `Storage write failed: ${
          storageErr instanceof Error ? storageErr.message : String(storageErr)
        }`;
        setIndexing({
          active: false,
          current: processed,
          total: list.length,
          label: 'Failed to save Knowledge Base to device storage',
          errors: [errMsg, ...errors],
          status: 'error',
          discovered: list.length,
          indexed: indexedCount,
          failed: failedCount,
          skipped: skippedCount,
        });
        return;
      }

      const wasCancelled = indexCancelRef.current;
      const status = wasCancelled
        ? 'cancelled'
        : failedCount > 0 || skippedCount > 0
          ? 'partial'
          : 'complete';

      setIndexing({
        active: false,
        current: processed,
        total: list.length,
        label: wasCancelled
          ? `Indexing cancelled — processed ${processed} of ${list.length} (${indexedCount} saved)`
          : status === 'partial'
            ? `Indexed ${indexedCount} of ${list.length} files (${skippedCount} skipped, ${failedCount} failed)`
            : `Indexing complete (${indexedCount} ${indexedCount === 1 ? 'document' : 'documents'} saved)`,
        errors,
        status,
        discovered: list.length,
        indexed: indexedCount,
        failed: failedCount,
        skipped: skippedCount,
      });
    },
    [persistKnowledgeChunks],
  );

  const handleAddKnowledgeFolder = useCallback(async () => {
    const bridge = getKittaAndroidBridge();
    if (bridge?.pickFolder) {
      bridge.pickFolder('knowledge');
      return;
    }

    const picker = (window as unknown as {showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle>})
      .showDirectoryPicker;
    if (!picker) {
      setIndexing({
        active: false,
        current: 0,
        total: 0,
        label: 'Folder picker unavailable',
        errors: [
          'Folder selection requires the Kitta Android app or Desktop Chrome/Edge. Use "Add files" in this browser.',
        ],
        status: 'error',
      });
      return;
    }

    try {
      const dir = await picker();
      indexCancelRef.current = false;
      const errors: string[] = [];
      const scannedFiles: Array<{rel: string; file: File}> = [];
      let discoveredFiles = 0;
      let skippedSubfolders = 0;
      let ignoredNonDocs = 0;
      let skippedByLimit = 0;
      let skippedBySize = 0;
      let inspected = 0;

      // Read ONLY direct files inside the selected folder (no subfolder descent)
      const iter = (
        dir as unknown as {entries: () => AsyncIterable<[string, FileSystemHandle]>}
      ).entries();
      for await (const [name, entry] of iter) {
        if (inspected >= MAX_BROWSER_ENTRIES_INSPECT) break;
        inspected++;
        if (name.startsWith('.')) continue;
        if (entry.kind !== 'file') {
          skippedSubfolders++;
          continue;
        }
        discoveredFiles++;
        if (!isSupportedKnowledgeFile(name)) {
          ignoredNonDocs++;
          if (ignoredNonDocs <= 25) {
            errors.push(`${name}: unsupported format`);
          }
          continue;
        }
        if (scannedFiles.length >= MAX_BROWSER_FILES_SCAN) {
          skippedByLimit++;
          continue;
        }
        try {
          const f = await (entry as FileSystemFileHandle).getFile();
          if (f.size > MAX_BROWSER_KNOWLEDGE_FILE_BYTES) {
            skippedBySize++;
            errors.push(`${name}: Exceeds 16 MB limit`);
            continue;
          }
          scannedFiles.push({rel: name, file: f});
        } catch {
          errors.push(`${name}: Unable to read file`);
        }
      }

      const fileLimitReached = skippedByLimit > 0;
      const depthLimitReached = skippedSubfolders > 0;
      if (fileLimitReached) {
        errors.push(
          `Scan limit reached (${MAX_BROWSER_FILES_SCAN} files): ${skippedByLimit} additional file(s) not processed.`,
        );
      }
      if (depthLimitReached) {
        errors.push(
          `Single-folder scan scope: ${skippedSubfolders} subfolder(s) were not descended automatically.`,
        );
      }

      const skippedCount = skippedByLimit + skippedBySize + ignoredNonDocs;
      const newChunksBySource = new Map<string, KnowledgeChunk[]>();
      let processed = 0;
      let indexedCount = 0;
      let failedCount = 0;

      setIndexing({
        active: true,
        current: 0,
        total: scannedFiles.length,
        label: `Indexing folder "${dir.name}"…`,
        errors: [],
        status: 'running',
        discovered: discoveredFiles,
      });

      for (let i = 0; i < scannedFiles.length; i++) {
        if (indexCancelRef.current) break;
        const {rel, file} = scannedFiles[i];
        processed++;
        setIndexing({
          active: true,
          current: processed,
          total: scannedFiles.length,
          label: `Indexing ${rel}`,
          errors: [...errors],
          status: 'running',
          discovered: discoveredFiles,
          indexed: indexedCount,
          failed: failedCount,
          skipped: skippedCount,
        });
        try {
          const text = await extractTextFromFile(file);
          if (!text.trim()) {
            failedCount++;
            errors.push(`${rel}: Empty or unreadable text`);
            continue;
          }
          newChunksBySource.set(rel, createChunksForDocument(rel, text));
          indexedCount++;
        } catch (err) {
          failedCount++;
          errors.push(`${rel}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      const prevChunks = knowledgeChunksRef.current;
      const remaining = prevChunks.filter((c) => !newChunksBySource.has(c.source));
      const added = [...newChunksBySource.values()].flat();
      const merged = [...remaining, ...added];

      try {
        await persistKnowledgeChunks(merged);
      } catch (storageErr) {
        const errMsg = `Storage write failed: ${
          storageErr instanceof Error ? storageErr.message : String(storageErr)
        }`;
        setIndexing({
          active: false,
          current: processed,
          total: scannedFiles.length,
          label: `Failed to save Knowledge Base for "${dir.name}"`,
          errors: [errMsg, ...errors],
          status: 'error',
          discovered: discoveredFiles,
          indexed: indexedCount,
          failed: failedCount,
          skipped: skippedCount,
          truncated: fileLimitReached || depthLimitReached,
        });
        return;
      }

      const wasCancelled = indexCancelRef.current;
      const truncated = fileLimitReached || depthLimitReached;
      const notes: string[] = [];
      if (fileLimitReached) {
        notes.push(`truncated at ${MAX_BROWSER_FILES_SCAN}-file limit (${skippedByLimit} skipped)`);
      }
      if (depthLimitReached) {
        notes.push(`${skippedSubfolders} subfolder${skippedSubfolders === 1 ? '' : 's'} not descended`);
      }
      if (ignoredNonDocs > 0) {
        notes.push(`${ignoredNonDocs} non-document file${ignoredNonDocs === 1 ? '' : 's'} ignored`);
      }
      const noteSuffix = notes.length > 0 ? ` (${notes.join('; ')})` : '';
      const status = wasCancelled
        ? 'cancelled'
        : truncated || failedCount > 0 || errors.length > 0
          ? 'partial'
          : 'complete';

      setIndexing({
        active: false,
        current: processed,
        total: scannedFiles.length,
        label: wasCancelled
          ? `Indexing cancelled for "${dir.name}" — processed ${processed} of ${scannedFiles.length} (${indexedCount} saved)`
          : truncated
            ? `Partially indexed "${dir.name}"${noteSuffix}`
            : `Indexed folder "${dir.name}"${noteSuffix}`,
        errors,
        status,
        discovered: discoveredFiles,
        indexed: indexedCount,
        failed: failedCount,
        skipped: skippedCount,
        truncated,
      });
    } catch {
      // User cancelled picker
    }
  }, [persistKnowledgeChunks]);

  const handleIndexWorkspaceFiles = useCallback(async () => {
    const indexable = files.filter((f) => isSupportedKnowledgeFile(f.name));
    if (!indexable.length) return;
    indexCancelRef.current = false;

    setIndexing({
      active: true,
      current: 0,
      total: indexable.length,
      label: 'Indexing workspace documents with LiteParse…',
      errors: [],
      status: 'running',
      discovered: files.length,
    });

    const syncedBySource = new Map<string, KnowledgeChunk[]>();
    const errors: string[] = [];
    const bridge = getKittaAndroidBridge();
    let processed = 0;
    let indexedCount = 0;
    let failedCount = 0;
    const skippedCount = files.length - indexable.length;

    for (let i = 0; i < indexable.length; i++) {
      if (indexCancelRef.current) break;
      const f = indexable[i];
      processed++;
      setIndexing({
        active: true,
        current: processed,
        total: indexable.length,
        label: `Syncing ${f.path}`,
        errors: [...errors],
        status: 'running',
        discovered: files.length,
        indexed: indexedCount,
        failed: failedCount,
        skipped: skippedCount,
      });
      try {
        let extracted = '';
        const isBinaryDoc = /\.(pdf|docx|xlsx|pptx)$/i.test(f.name);
        if (isBinaryDoc) {
          if (f.origin === 'fs-handle' && bridge?.readFolderFile) {
            const parsed = JSON.parse(bridge.readFolderFile(f.path)) as {
              encoding?: 'base64' | 'utf8';
              content?: string;
            };
            if (parsed.encoding === 'base64' && parsed.content) {
              extracted = await extractTextFromFile(decodeBase64ToFile(parsed.content, f.name));
            }
          } else if (f.origin === 'fs-handle' && workspaceRoot) {
            const fh = await workspaceRoot.getFileHandle(f.name);
            extracted = await extractTextFromFile(await fh.getFile());
          }
        } else {
          const rawText = f.needsRead ? await handleReadWorkspaceFile(f.path) : f.content;
          if (/\.(html?|rtf)$/i.test(f.name)) {
            extracted = await extractTextFromFile(new File([rawText], f.name, {type: 'text/html'}));
          } else {
            extracted = normalizeUnicodeText(rawText);
          }
        }

        if (extracted.trim()) {
          syncedBySource.set(f.path, createChunksForDocument(f.path, extracted));
          indexedCount++;
        } else {
          failedCount++;
          errors.push(`${f.path}: Empty or unreadable text`);
        }
      } catch (err) {
        failedCount++;
        errors.push(`${f.path}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const prevChunks = knowledgeChunksRef.current;
    const processedPaths = new Set(indexable.slice(0, processed).map((f) => f.path));
    const kept = prevChunks.filter((c) => !processedPaths.has(c.source));
    const merged = [...kept, ...[...syncedBySource.values()].flat()];

    try {
      await persistKnowledgeChunks(merged);
    } catch (storageErr) {
      const errMsg = `Storage write failed: ${
        storageErr instanceof Error ? storageErr.message : String(storageErr)
      }`;
      setIndexing({
        active: false,
        current: processed,
        total: indexable.length,
        label: 'Failed to save synced workspace documents',
        errors: [errMsg, ...errors],
        status: 'error',
        discovered: files.length,
        indexed: indexedCount,
        failed: failedCount,
        skipped: skippedCount,
      });
      return;
    }

    const wasCancelled = indexCancelRef.current;
    const status = wasCancelled ? 'cancelled' : failedCount > 0 ? 'partial' : 'complete';

    setIndexing({
      active: false,
      current: processed,
      total: indexable.length,
      label: wasCancelled
        ? `Workspace sync cancelled — processed ${processed} of ${indexable.length} (${indexedCount} saved)`
        : failedCount > 0
          ? `Workspace sync partial — saved ${indexedCount} of ${indexable.length} documents (${failedCount} failed)`
          : `Workspace documents indexed and saved (${indexedCount})`,
      errors,
      status,
      discovered: files.length,
      indexed: indexedCount,
      failed: failedCount,
      skipped: skippedCount,
    });
  }, [files, handleReadWorkspaceFile, persistKnowledgeChunks, workspaceRoot]);

  const handleClearKnowledge = useCallback(async () => {
    try {
      await persistKnowledgeChunks([]);
      setIndexing({
        active: false,
        current: 0,
        total: 0,
        label: 'Knowledge index cleared',
        errors: [],
        status: 'idle',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setIndexing({
        active: false,
        current: 0,
        total: 0,
        label: `Failed to clear Knowledge Base: ${msg}`,
        errors: [msg],
        status: 'error',
      });
    }
  }, [persistKnowledgeChunks]);

  const handleNewChat = useCallback(() => {
    const fresh = createEmptySession();
    setSessions((prev) => [fresh, ...prev]);
    setActiveSessionId(fresh.id);
  }, []);

  const handleDeleteSession = useCallback(
    (id: string) => {
      const filtered = sessions.filter((s) => s.id !== id);
      if (filtered.length === 0) {
        const fresh = createEmptySession();
        setSessions([fresh]);
        setActiveSessionId(fresh.id);
        return;
      }
      setSessions(filtered);
      if (activeSessionId === id) {
        setActiveSessionId(filtered[0].id);
      }
    },
    [activeSessionId, sessions],
  );

  const folderPickerSupported = Boolean(
    diagnostics?.fsAccessSupported ||
      'showDirectoryPicker' in window ||
      isRunningInsideNativeApp(),
  );

  return (
    <div className="h-[100dvh] w-full flex flex-col lg:flex-row overflow-hidden bg-[#F7F8FA] dark:bg-[#0B0D11] text-[#111318] dark:text-[#F1F3F6]">
      {/* Desktop Left Navigation Rail (1440px full-viewport layout) */}
      <aside className="hidden lg:flex lg:w-64 shrink-0 flex-col border-r border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-[#11141B]">
        <div className="px-5 py-5 border-b border-slate-200/80 dark:border-slate-800/80 flex items-center gap-3">
          {!iconFailed ? (
            <img
              src={APP_ICON_URL}
              alt="Kitta Mobile AI"
              referrerPolicy="no-referrer"
              onError={() => setIconFailed(true)}
              className="w-9 h-9 rounded-xl object-cover shadow-xs shrink-0"
            />
          ) : (
            <div className="w-9 h-9 rounded-xl bg-teal-700 text-white font-display font-bold flex items-center justify-center shrink-0">
              K
            </div>
          )}
          <span className="font-display font-bold text-base tracking-tight text-slate-900 dark:text-white whitespace-nowrap">
            Kitta Mobile AI
          </span>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-3 px-3.5 min-h-[44px] rounded-xl text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300 font-semibold'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200/80 dark:border-slate-800/80 space-y-3">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            <div className="font-medium text-slate-800 dark:text-slate-200 truncate">
              {activeModelId ? activeModelId.replace(/-MLC$/i, '') : 'No local GPU model'}
            </div>
            <div className="mt-0.5 tabular-nums">
              {knowledgeChunks.length} knowledge chunks · {isOnline ? 'Online' : 'Offline'}
            </div>
          </div>
          <PWAInstallButton />
        </div>
      </aside>

      {/* Main Content Area (No redundant mobile top bar) */}
      <main className="flex-1 min-h-0 min-w-0 overflow-hidden pt-safe pb-[68px] lg:pt-0 lg:pb-0">
        {activeTab === 'chat' && (
          <ChatView
            sessions={sessions}
            activeSession={activeSession}
            activeModelId={activeModelId}
            isGenerating={isGenerating}
            generationStage={generationStage}
            webEnabled={webEnabled}
            docsEnabled={docsEnabled}
            deepVerifyEnabled={deepVerifyEnabled}
            knowledgeCount={knowledgeChunks.length}
            onToggleWeb={() => setWebEnabled((v) => !v)}
            onToggleDocs={() => setDocsEnabled((v) => !v)}
            onToggleDeepVerify={() => setDeepVerifyEnabled((v) => !v)}
            onSend={handleSendMessage}
            onStop={handleStopGeneration}
            onNewChat={handleNewChat}
            onSelectSession={(id) => setActiveSessionId(id)}
            onDeleteSession={handleDeleteSession}
            onOpenModels={() => setActiveTab('models')}
            historyOpen={historyOpen}
            onSetHistoryOpen={setHistoryOpen}
          />
        )}

        {activeTab === 'models' && (
          <ModelsView
            catalog={catalog}
            localPackages={localPackages}
            workspaceModelsDiscovery={workspaceModelsDiscovery}
            activeModelId={activeModelId}
            loadingModelId={loadingModelId}
            loadProgress={loadProgress}
            loadStatusText={loadStatusText}
            deviceLostNotice={deviceLostNotice}
            webGpuAvailable={diagnostics?.webGpuAvailable ?? 'gpu' in navigator}
            webllmSource={diagnostics?.webllmSource || 'ready'}
            workspaceConnected={workspaceMode === 'fs-handle'}
            onLoadModel={handleLoadModel}
            onUnloadModel={handleUnloadModel}
            onClearModelCacheById={handleClearModelCacheById}
            onDismissDeviceLost={() => setDeviceLostNotice('')}
            onRefreshLocalModels={handleRefreshLocalModels}
            onGoToFiles={() => setActiveTab('files')}
          />
        )}

        {activeTab === 'files' && (
          <FilesView
            files={files}
            subfolders={workspaceSubfolders}
            canNavigateUp={folderParentStack.length > 0}
            workspaceMode={workspaceMode}
            workspaceName={workspaceName}
            folderPickerSupported={folderPickerSupported}
            workspaceNotice={workspaceNotice}
            isConnectingFolder={isConnectingFolder}
            activeModelId={activeModelId}
            isGenerating={isGenerating}
            projectAnswer={projectAnswer}
            onConnectFolder={handleConnectFolder}
            onOpenSubfolder={handleOpenSubfolder}
            onNavigateUp={handleNavigateFolderUp}
            onDisconnectFolder={handleDisconnectFolder}
            onImportFiles={handleImportWorkspaceFiles}
            onReadFile={handleReadWorkspaceFile}
            onCreateFile={handleCreateFile}
            onSaveFile={handleSaveFile}
            onDeleteFile={handleDeleteFile}
            onAskProject={handleAskProject}
            onStopGeneration={handleStopGeneration}
          />
        )}

        {activeTab === 'knowledge' && (
          <KnowledgeView
            chunks={knowledgeChunks}
            indexing={indexing}
            onImportFiles={handleImportKnowledgeFiles}
            onAddFolder={handleAddKnowledgeFolder}
            onIndexWorkspace={handleIndexWorkspaceFiles}
            onStopIndexing={() => {
              indexCancelRef.current = true;
            }}
            onClearIndex={handleClearKnowledge}
          />
        )}

        {activeTab === 'setup' && (
          <SetupView
            theme={theme}
            onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            systemPrompt={systemPrompt}
            onSaveSystemPrompt={(val) => {
              setSystemPrompt(val);
              saveSystemPrompt(val);
            }}
            memoryNotes={memoryNotes}
            onSaveMemoryNotes={(val) => {
              setMemoryNotes(val);
              saveMemoryNotes(val);
            }}
            genSettings={genSettings}
            onSaveGenSettings={(settings) => {
              setGenSettings(settings);
              saveGenSettings(settings);
            }}
            webSettings={webSettings}
            onSaveWebSettings={(settings) => {
              setWebSettings(settings);
              saveWebSettings(settings);
            }}
            diagnostics={diagnostics}
            onRefreshDiagnostics={refreshDiagnostics}
            onRunSanityTest={runModelSanityTest}
            onTestWebSearch={async (q) => {
              const res = await performWebSearch(q, new AbortController().signal);
              return {provider: res.provider, count: res.results.length, sample: res.answer || res.results[0]?.title || ''};
            }}
            onClearModelCache={clearWebLLMBrowserCache}
            activeModelId={activeModelId}
            appIconUrl={APP_ICON_URL}
          />
        )}
      </main>

      {/* Mobile Fixed Bottom Tab Bar (Ergonomic Thumb Zone) */}
      <nav
        aria-label="Primary navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 dark:bg-[#11141B]/95 backdrop-blur-md border-t border-slate-200/80 dark:border-slate-800/80 pb-safe"
      >
        <div className="grid grid-cols-5 items-center h-16">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex flex-col items-center justify-center min-h-[48px] transition-colors ${
                  active
                    ? 'text-teal-700 dark:text-teal-400'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[10px] font-semibold tracking-tight mt-1 whitespace-nowrap">
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Non-intrusive Offline Indicator */}
      {!isOnline && (
        <div className="fixed bottom-20 lg:bottom-5 left-4 z-50 flex items-center gap-2 rounded-xl bg-amber-600 px-3.5 py-2 text-xs font-medium text-white shadow-lg">
          <WifiOff className="w-3.5 h-3.5 shrink-0" />
          <span>Offline Mode — Local models &amp; vault active</span>
        </div>
      )}
    </div>
  );
}
