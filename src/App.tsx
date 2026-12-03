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
  saveGenSettings,
  saveKnowledgeChunks,
  saveMemoryNotes,
  saveSessions,
  saveSystemPrompt,
  saveVaultFile,
  saveWebSettings,
  safeStorageGet,
  safeStorageSet,
  StorageError,
  evictOldSessions,
} from './lib/storage';
import {
  answerLocalTimeQuestion,
  answerSimpleMathQuestion,
  buildContextMessages,
  fitEvidencePrompt,
  isCorruptedLlmOutput,
  parseChatCommand,
  shouldUseWebSearch,
} from './lib/tools';
import {dedupeSearchSources, parseNativeSearchJson} from './lib/websearch';
import {
  clearModelCache,
  clearWebLLMBrowserCache,
  collectRuntimeDiagnostics,
  getActiveEngine,
  getActiveModelId,
  getFullModelCatalog,
  interruptModelGeneration,
  loadModelById,
  loadWebLLMRuntime,
  runModelSanityTest,
  scanLocalWorkspaceModels,
  scanModelPackagesFromFiles,
  type NativeModelFolderInfo,
  streamLocalCompletion,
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
} from './types';

const APP_ICON_URL = appIconImg;

interface NativePickedFile {
  path: string;
  name: string;
  size: number;
  lastModified?: number;
  encoding?: 'base64' | 'utf8';
  content: string;
  /** Workspace-only lazy entry: content is read on demand via readWorkspaceFile. */
  lazy?: boolean;
}

interface NativeFolderPayload {
  purpose?: string;
  folderName?: string;
  treeUri?: string;
  files?: NativePickedFile[];
  skipped?: string[];
  error?: string;
  // Scan completeness metadata reported by the native scanner (FIX-05).
  scanComplete?: boolean;
  fileLimitReached?: boolean;
  depthLimitReached?: boolean;
  payloadLimitReached?: boolean;
  discoveredCount?: number;
  processedCount?: number;
  skippedCount?: number;
  /** Knowledge files arrive via __kittaOnKnowledgeBatch, not payload.files. */
  batched?: boolean;
  /** Total number of knowledge batches expected (when batched). */
  totalBatches?: number;
  /** Files skipped because their extension is not a supported document type. */
  unsupportedCount?: number;
  unsupportedSample?: string[];
  /** Model weight shards recognized under models/ (not document files). */
  modelAssetCount?: number;
  modelFolders?: NativeModelFolderInfo[];
}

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
  const [docsEnabled, setDocsEnabled] = useState(false);
  const [deepVerifyEnabled, setDeepVerifyEnabled] = useState(true);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generationStage, setGenerationStage] = useState('');
  const abortControllerRef = useRef<AbortController | null>(null);
  const corruptedOutputRef = useRef(false);

  // Models state
  const [catalog, setCatalog] = useState<ModelCatalogItem[]>(() => getFullModelCatalog());
  const [activeModelId, setActiveModelId] = useState<string | null>(null);
  const [loadingModelId, setLoadingModelId] = useState<string | null>(null);
  const [loadProgress, setLoadProgress] = useState(0);
  const [loadStatusText, setLoadStatusText] = useState('');
  const [localPackages, setLocalPackages] = useState<LocalModelPackage[]>([]);
  const nativeModelFoldersRef = useRef<NativeModelFolderInfo[]>([]);

  // Workspace & Files state
  const [workspaceRoot, setWorkspaceRoot] = useState<FileSystemDirectoryHandle | null>(null);
  const [workspaceName, setWorkspaceName] = useState('Kitta Device Vault');
  const [workspaceMode, setWorkspaceMode] = useState<'vault' | 'fs-handle'>('vault');
  const [workspaceNotice, setWorkspaceNotice] = useState('');
  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [projectAnswer, setProjectAnswer] = useState('');

  // Knowledge RAG state
  const [knowledgeChunks, setKnowledgeChunks] = useState<KnowledgeChunk[]>([]);
  const [indexing, setIndexing] = useState<IndexingProgress>({
    active: false,
    current: 0,
    total: 0,
    label: '',
    errors: [],
  });
  const indexCancelRef = useRef(false);

  // Setup state
  const [systemPrompt, setSystemPrompt] = useState(() => loadSystemPrompt());
  const [memoryNotes, setMemoryNotes] = useState(() => loadMemoryNotes());
  const [genSettings, setGenSettings] = useState<GenerationSettings>(() => loadGenSettings());
  const [webSettings, setWebSettings] = useState<WebSearchSettings>(() => loadWebSettings());
  // The composer pill and the Setup master switch share one persisted source
  // of truth: webSettings.enabled.
  const webEnabled = webSettings.enabled;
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

  // Keep a synchronous mirror of the knowledge index so async persistence always
  // merges against the latest chunks instead of a stale render closure.
  const knowledgeChunksRef = useRef<KnowledgeChunk[]>([]);

  useEffect(() => {
    knowledgeChunksRef.current = knowledgeChunks;
  }, [knowledgeChunks]);

  // Persist first, then update the UI. A storage failure is surfaced to the caller
  // so indexing can never report success when nothing was actually saved.
  const persistKnowledgeChunks = useCallback(
    async (
      next: KnowledgeChunk[],
      onError?: (message: string) => void,
    ): Promise<boolean> => {
      const attempt = async (evicted: boolean): Promise<boolean> => {
        try {
          await saveKnowledgeChunks(next);
          knowledgeChunksRef.current = next;
          setKnowledgeChunks(next);
          return true;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const isQuota =
            err instanceof StorageError &&
            (message.includes('storage is full') || message.includes('QuotaExceeded'));
          console.error('[knowledge] Failed to persist the knowledge index:', err);
          if (isQuota && !evicted) {
            // Try to free space by evicting old chat sessions, then retry once.
            try {
              const removed = await evictOldSessions(10);
              if (removed > 0) {
                return attempt(true);
              }
            } catch {
              // Fall through to error reporting.
            }
          }
          onError?.(message);
          return false;
        }
      };
      return attempt(false);
    },
    [],
  );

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
      // Sessions are now authoritative — allow the persistence effect to save them.
      sessionsLoadedRef.current = true;

      setFiles(loadedFiles);

      // Automatically seed knowledge index from starter workspace files if index is empty
      if (loadedChunks.length === 0 && loadedFiles.length > 0) {
        const seeded = loadedFiles.flatMap((f) => createChunksForDocument(f.path, f.content));
        const persisted = await persistKnowledgeChunks(seeded, (message) => {
          setIndexing({
            active: false,
            current: 0,
            total: 0,
            label: 'Knowledge index could not be saved',
            errors: [message],
            persisted: false,
          });
        });
        if (!persisted) {
          // Keep the in-memory index usable for this session, but do not claim it was saved.
          knowledgeChunksRef.current = seeded;
          setKnowledgeChunks(seeded);
        }
      } else {
        knowledgeChunksRef.current = loadedChunks;
        setKnowledgeChunks(loadedChunks);
      }

      await loadWebLLMRuntime(null);
      if (mounted) {
        setCatalog(getFullModelCatalog());
        await refreshDiagnostics();
        // Restores both the workspace and the previously selected Knowledge folder.
        getKittaAndroidBridge()?.restoreSavedFolder?.();
      }
    })().catch((err) => {
      console.error('[bootstrap] Initialization failed:', err);
    });

    return () => {
      mounted = false;
    };
  }, [persistKnowledgeChunks, refreshDiagnostics]);

  // Persist sessions cleanly whenever they update — but never before the
  // bootstrap load has resolved, or the empty initial session would wipe
  // previously saved chats in IndexedDB.
  useEffect(() => {
    if (sessionsLoadedRef.current && sessions.length > 0) {
      void saveSessions(sessions).catch((err) => {
        console.error('[storage] Failed to persist chat sessions:', err);
      });
    }
  }, [sessions]);

  const activeSession = useMemo(() => {
    return sessions.find((s) => s.id === activeSessionId) || sessions[0];
  }, [sessions, activeSessionId]);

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
    async (query: string, signal: AbortSignal): Promise<{answer: string; results: WebSource[]}> => {
      // Execution-layer enforcement of the master switch: even if a caller
      // reaches this function directly, OFF means no network search runs.
      if (!webSettings.enabled) {
        throw new Error('Web Search is turned OFF.');
      }

      // Client provider config is sent to our own /api/web-search endpoint.
      // Keys stay in this device's localStorage and are only transmitted to
      // the app's own server over the same origin — never to third parties.
      const providersPayload: Record<string, {enabled: boolean; apiKey?: string; endpoint?: string}> = {};
      for (const [key, cfg] of Object.entries(webSettings.providers)) {
        providersPayload[key === 'public-web' ? 'publicWeb' : key] = {
          enabled: cfg.enabled,
          ...(cfg.apiKey ? {apiKey: cfg.apiKey} : {}),
          ...(cfg.endpoint ? {endpoint: cfg.endpoint} : {}),
        };
      }

      try {
        const res = await fetch('/api/web-search', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            query,
            topic: webSettings.topic,
            depth: webSettings.depth,
            provider: webSettings.provider === 'auto' ? undefined : webSettings.provider,
            providers: providersPayload,
          }),
          signal,
        });
        if (res.ok) {
          const data = (await res.json()) as {answer?: string; results?: WebSource[]};
          return {
            answer: String(data.answer || ''),
            results: dedupeSearchSources(
              (Array.isArray(data.results) ? data.results : []).map((s) => ({
                title: String(s.title || ''),
                url: String(s.url || ''),
                content: String(s.content || ''),
                publishedAt: s.publishedAt,
                provider: s.provider,
              })),
              6,
            ),
          };
        }
        // Non-OK (404 inside the standalone APK, or a 502 provider failure):
        // fall through to the native bridge / direct public-web path.
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') throw err;
        // Fall through to native bridge, then direct public web synthesis.
      }

      // Native Android bridge: HTTPS search executed inside the APK, where no
      // /api/web-search server exists and browser fetch is CORS-blocked.
      // parseNativeSearchJson throws on {error} payloads and malformed JSON so
      // failures propagate instead of silently returning empty results.
      if (isRunningInsideNativeApp()) {
        const bridge = getKittaAndroidBridge();
        if (typeof bridge?.webSearchJson === 'function') {
          // webSearchJson is now async: it returns a {status:'pending',requestId}
          // marker immediately and delivers results via __kittaOnWebSearchResult.
          const raw = bridge.webSearchJson(query, 5);
          let requestId: string | null = null;
          try {
            const marker = JSON.parse(raw);
            if (marker.status === 'pending' && typeof marker.requestId === 'string') {
              requestId = marker.requestId;
            } else if (typeof marker.error === 'string') {
              throw new Error(marker.error);
            } else {
              // Fallback: treat raw as a direct JSON payload (older bridge).
              const parsed = parseNativeSearchJson(raw);
              return {answer: parsed.answer, results: parsed.results};
            }
          } catch {
            // If parsing the marker fails, fall through to public-web below.
          }
          if (requestId) {
            if (signal.aborted) {
              throw new DOMException('The operation was aborted.', 'AbortError');
            }
            const jsonPayload = await new Promise<string>((resolve, reject) => {
              const abortHandler = () => {
                nativeSearchPending.current.delete(requestId);
                reject(new DOMException('The operation was aborted.', 'AbortError'));
              };
              signal.addEventListener('abort', abortHandler, {once: true});
              nativeSearchPending.current.set(requestId, {
                resolve: (payload: string) => {
                  signal.removeEventListener('abort', abortHandler);
                  resolve(payload);
                },
                reject: (err: Error) => {
                  signal.removeEventListener('abort', abortHandler);
                  reject(err);
                },
                signal,
              });
            });
            const parsed = parseNativeSearchJson(jsonPayload);
            return {answer: parsed.answer, results: parsed.results};
          }
        }
      }

      // Direct CORS-enabled multilingual Wikipedia fallback (works inside standalone APK with zero backend)
      const hasKannada = /[\u0C80-\u0CFF]/.test(query);
      const hasDevanagari = /[\u0900-\u097F]/.test(query);
      const lang = hasKannada ? 'kn' : hasDevanagari ? 'hi' : 'en';
      const wikiRes = await fetch(
        `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=4&format=json&origin=*`,
        {signal},
      );
      if (!wikiRes.ok) {
        throw new Error(`Web search failed (${wikiRes.status})`);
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

      const results: WebSource[] = dedupeSearchSources(
        hits.map((h) => ({
          title: `${h.title} — Wikipedia (${lang.toUpperCase()})`,
          url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(h.title.replace(/ /g, '_'))}`,
          content: strip(h.snippet),
          provider: 'public-web',
        })),
        6,
      );

      return {
        answer: hits[0] ? `${hits[0].title}: ${strip(hits[0].snippet)}` : '',
        results,
      };
    },
    [webSettings],
  );

  // Master Web Search switch — shared by the composer pill and Setup. Persisted
  // inside webSettings so OFF survives restarts and is enforced in
  // performWebSearch/handleSendMessage, not just hidden in the UI.
  const handleToggleWebSearch = useCallback(() => {
    setWebSettings((prev) => {
      const next = {...prev, enabled: !prev.enabled};
      saveWebSettings(next);
      return next;
    });
  }, []);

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

      // Master switch enforcement at the pipeline level: an explicit /web
      // request while Web Search is OFF gets an honest notice — never a
      // silent local answer pretending to be web-grounded.
      if (forceMode === 'web' && !webEnabled) {
        updateActiveSessionMessages((prev) => [
          ...prev,
          {
            id: `sys-${Date.now()}`,
            role: 'system',
            content:
              'Web Search is turned **OFF**, so no live sources were fetched. ' +
              'Enable it with the **Web Search** pill above the composer or in **Setup → Web Synthesis**.',
            createdAt: new Date().toISOString(),
            mode: 'system',
          },
        ]);
        return;
      }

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

        // Deterministic Knowledge Base inventory — answered from real index
        // metadata in 0 ms so the LLM can never hallucinate file names.
        const kbInventory = answerKnowledgeInventoryQuestion(cleanText, knowledgeChunks);
        if (kbInventory !== null) {
          if (!docsEnabled) {
            updateActiveSessionMessages((prev) => [
              ...prev,
              {
                id: `sys-${Date.now()}`,
                role: 'system',
                content:
                  'Knowledge is turned **OFF**, so the index was not queried. ' +
                  'Enable it with the **Knowledge** pill above the composer.',
                createdAt: new Date().toISOString(),
                mode: 'system',
              },
            ]);
          } else {
            updateActiveSessionMessages((prev) => [
              ...prev,
              {
                id: `a-${Date.now()}`,
                role: 'assistant',
                content: kbInventory,
                createdAt: new Date().toISOString(),
                mode: 'instant-tool',
                latencyMs: Math.round(performance.now() - startTime),
              },
            ]);
          }
          return;
        }
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;
      corruptedOutputRef.current = false;
      setIsGenerating(true);

      const assistantId = `a-${Date.now() + 1}`;
      const shouldUseWeb = shouldUseWebSearch({forceMode, webEnabled, query: cleanText});

      let webSources: WebSource[] = [];
      let webContext = '';
      let webDirectAnswer = '';
      let knowledgeRefs: Array<{label: string; source: string}> = [];
      let knowledgeContext = '';

      try {
        // Stage 1: Gather local Knowledge Base evidence when enabled
        if (docsEnabled && knowledgeChunks.length > 0) {
          setGenerationStage('Searching local Knowledge Base…');
          const hits = searchKnowledgeIndex(knowledgeChunks, cleanText, 5);
          if (hits.length > 0) {
            const formatted = formatKnowledgeEvidence(hits, knowledgeChunks);
            knowledgeContext = formatted.context;
            knowledgeRefs = formatted.refs;
          }
        }

        // Stage 2: Gather live Web evidence when requested/detected
        if (shouldUseWeb) {
          setGenerationStage('Fetching verified web sources…');
          const data = await performWebSearch(cleanText, controller.signal);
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
        }

        const engine = getActiveEngine();

        // Fallback when no WebGPU model is loaded yet: still deliver high-value grounded output!
        if (!engine) {
          let fallbackText = '';
          if (webContext || knowledgeContext) {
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
        const combinedEvidence = [
          webContext ? `CURRENT WEB EVIDENCE (cite as [W1], [W2]):\n${webContext}` : '',
          knowledgeContext ? `LOCAL KNOWLEDGE EVIDENCE (cite as [K1], [K2]):\n${knowledgeContext}` : '',
        ]
          .filter(Boolean)
          .join('\n\n');

        if (combinedEvidence) {
          const fitted = fitEvidencePrompt({
            question: cleanText,
            evidence: combinedEvidence,
            header:
              'Use the evidence below carefully. Cite [W#] or [K#] for factual claims and clearly note any gaps.\n\n',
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

        const draft = await streamLocalCompletion({
          messages,
          genSettings,
          signal: controller.signal,
          onDelta: (partial) => {
            // Single-script repetition loop guard: abort immediately rather
            // than letting runaway text land in chat history.
            if (!corruptedOutputRef.current && isCorruptedLlmOutput(partial)) {
              corruptedOutputRef.current = true;
              controller.abort();
              return;
            }
            updateActiveSessionMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? {...m, content: partial} : m)),
            );
          },
        });

        // If the loop guard aborted mid-stream, streamLocalCompletion may still
        // resolve with partial text — treat it as a failure so the catch path
        // can substitute clean grounded output.
        if (corruptedOutputRef.current) {
          throw new DOMException('Generation produced repetitive output.', 'AbortError');
        }

        // Stage 2: Deep Quality self-verification & refinement pass (when enabled and not aborted)
        let finalOutput = draft;
        const isCompactModel = /(?:0\.5b|1b|1\.5b|2b)/i.test(activeModelId || '');
        if (deepVerifyEnabled && !isCompactModel && !controller.signal.aborted && draft.trim().length > 40) {
          setGenerationStage('Stage 2/2 · Verifying accuracy, script fidelity, and clarity…');
          // Stage 2 must see the same verified evidence as Stage 1 — without
          // it the small model rewrites or invents facts it cannot ground.
          const reviewPrompt =
            `Review and refine the draft answer below using ONLY the verified evidence provided. ` +
            `Fix any inaccuracies, remove anything unsupported by the evidence, preserve valid [W#]/[K#] citations, match the user's original language/script (English, Kannada, or Devanagari), and output ONLY the final improved answer.\n\n` +
            (combinedEvidence
              ? `VERIFIED EVIDENCE:\n${combinedEvidence.slice(0, 3500)}\n\n`
              : '') +
            `USER QUESTION:\n${cleanText}\n\nDRAFT ANSWER:\n${draft}`;

          const refineMessages = buildContextMessages({
            history: [],
            userText: reviewPrompt,
            systemPrompt,
            memoryNotes,
            genSettings,
            modelId: activeModelId,
          });

          const refined = await streamLocalCompletion({
            messages: refineMessages,
            genSettings: {
              ...genSettings,
              temperature: Math.min(genSettings.temperature, 0.12),
            },
            signal: controller.signal,
            onDelta: (partial) => {
              if (!corruptedOutputRef.current && isCorruptedLlmOutput(partial)) {
                corruptedOutputRef.current = true;
                controller.abort();
                return;
              }
              if (partial.trim().length > 10) {
                updateActiveSessionMessages((prev) =>
                  prev.map((m) => (m.id === assistantId ? {...m, content: partial} : m)),
                );
              }
            },
          });
          if (refined.trim().length > 20) {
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
        if (corruptedOutputRef.current) {
          // Loop guard fired: replace the corrupted partial bubble with clean
          // grounded output built only from real retrieved sources.
          const blocks: string[] = [
            'Generation was stopped because the model began repeating text. ' +
              'Here is the grounded material retrieved for your question:',
          ];
          if (webSources.length > 0) {
            blocks.push(
              '### Web Sources Retrieved\n' +
                webSources
                  .map(
                    (s, i) =>
                      `- **[W${i + 1}] ${s.title}** — ${s.url}\n  ${s.content.slice(0, 240)}${s.content.length > 240 ? '…' : ''}`,
                  )
                  .join('\n'),
            );
          }
          if (knowledgeRefs.length > 0) {
            blocks.push(
              '### Matching Local Knowledge\n' +
                knowledgeRefs.map((r) => `- [${r.label}] ${r.source}`).join('\n'),
            );
          }
          if (webSources.length === 0 && knowledgeRefs.length === 0) {
            blocks.push(
              '_No web or knowledge sources were retrieved for this query. Try rephrasing, enabling Web Search or Knowledge, or switching to a larger model._',
            );
          }
          updateActiveSessionMessages((prev) => [
            ...prev.filter((m) => m.id !== assistantId),
            {
              id: assistantId,
              role: 'assistant',
              content: blocks.join('\n\n'),
              createdAt: new Date().toISOString(),
              mode: shouldUseWeb ? 'web-synthesis' : 'local-llm',
              sources: webSources,
              knowledgeRefs,
              latencyMs: Math.round(performance.now() - startTime),
            },
          ]);
        } else {
          const message = isAbort
            ? 'Generation cancelled.'
            : `Error: ${err instanceof Error ? err.message : String(err)}`;
          updateActiveSessionMessages((prev) => [
            // Drop the empty streaming bubble so an early failure leaves no
            // orphaned "…" assistant message behind.
            ...prev.filter((m) => !(m.id === assistantId && !m.content.trim())),
            {
              id: `sys-${Date.now()}`,
              role: 'system',
              content: message,
              createdAt: new Date().toISOString(),
              mode: 'system',
            },
          ]);
        }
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
      isGenerating,
      knowledgeChunks,
      memoryNotes,
      performWebSearch,
      systemPrompt,
      updateActiveSessionMessages,
      webEnabled,
    ],
  );

  // Model loading handler
  useEffect(() => {
    const onNativeLoaded = (event: Event) => {
      const detail = (event as CustomEvent<{modelId?: string}>).detail;
      if (detail?.modelId) {
        setActiveModelId(detail.modelId);
        setLoadingModelId(null);
        setLoadProgress(1);
        setLoadStatusText('Native GGUF model ready.');
        void refreshDiagnostics();
      }
    };
    const onNativeLoading = (event: Event) => {
      const detail = (event as CustomEvent<{modelName?: string}>).detail;
      setLoadingModelId(detail?.modelName || 'Native GGUF');
      setLoadProgress(0.1);
      setLoadStatusText('Copying and loading GGUF model on device…');
    };
    const onNativeError = (event: Event) => {
      const detail = (event as CustomEvent<{message?: string}>).detail;
      setLoadingModelId(null);
      setLoadStatusText(detail?.message || 'Native model load failed.');
    };
    window.addEventListener('kitta-native-model-loading', onNativeLoading);
    window.addEventListener('kitta-native-model-loaded', onNativeLoaded);
    window.addEventListener('kitta-native-model-error', onNativeError);
    return () => {
      window.removeEventListener('kitta-native-model-loading', onNativeLoading);
      window.removeEventListener('kitta-native-model-loaded', onNativeLoaded);
      window.removeEventListener('kitta-native-model-error', onNativeError);
    };
  }, [refreshDiagnostics]);

  const handleLoadModel = useCallback(
    async (modelId: string) => {
      if (loadingModelId) return; // Guard against concurrent model loads
      setLoadingModelId(modelId);
      setLoadProgress(0.02);
      setLoadStatusText('Preparing WebGPU engine…');
      try {
        await loadModelById(
          modelId,
          genSettings.contextLimit,
          (progress, text) => {
            setLoadProgress(progress);
            setLoadStatusText(text);
          },
          workspaceRoot,
        );
        setActiveModelId(modelId);
        setCatalog(getFullModelCatalog());
        await refreshDiagnostics();
      } catch (err) {
        setLoadStatusText(
          `Load failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        // The engine was unloaded before the load attempt — resync UI state so
        // we never display a stale "active" model.
        setActiveModelId(getActiveModelId());
      } finally {
        setLoadingModelId(null);
      }
    },
    [genSettings.contextLimit, loadingModelId, refreshDiagnostics, workspaceRoot],
  );

  const handleUnloadModel = useCallback(async () => {
    await unloadModel();
    setActiveModelId(null);
  }, []);

  const handleRefreshLocalModels = useCallback(async () => {
    if (workspaceRoot) {
      const pkgs = await scanLocalWorkspaceModels(workspaceRoot);
      setLocalPackages(pkgs);
    } else {
      // SAF lazy-scan mode: derive packages from the loaded file list.
      // Pass bridge.readWorkspaceFile so scanModelPackagesFromFiles can read
      // kitta-model.json manifests on demand for lazy entries on Android.
      const bridge = getKittaAndroidBridge();
      setLocalPackages(
        scanModelPackagesFromFiles(
          files,
          nativeModelFoldersRef.current,
          bridge?.readWorkspaceFile ?? undefined,
        ),
      );
    }
  }, [workspaceRoot, files]);

  // Receive Android SAF folder selection results (ACTION_OPEN_DOCUMENT_TREE)
  /** Knowledge batches received from the native side. Each entry carries
   *  batchIndex, totalBatches, totalFiles, and files so the WebView can
   *  verify that no batch was lost in transit (FIX-05). */
  const knowledgeBatchesRef = useRef<{
    batchIndex: number;
    totalBatches: number;
    totalFiles: number;
    files: NativePickedFile[];
  }[]>([]);
  /** Pending async native web-search requests: requestId -> {resolve, reject, signal}. */
  const nativeSearchPending = useRef<Map<string, {resolve: (v: string) => void; reject: (e: Error) => void; signal?: AbortSignal}>>(new Map());
  useEffect(() => {
    const win = window as unknown as {
      __kittaOnFolderPicked?: (jsonPayload: string) => void;
      __kittaOnKnowledgeBatch?: (batch: unknown) => void;
      __kittaOnWebSearchResult?: (requestId: string, jsonPayload: string) => void;
    };

    // Native knowledge files are streamed in small batches so large folders
    // are never truncated by a single evaluateJavascript payload. Each batch
    // carries batchIndex/totalBatches so the WebView can verify completeness.
    win.__kittaOnKnowledgeBatch = (batch) => {
      if (batch && typeof batch === 'object' && 'batchIndex' in batch) {
        const b = batch as { batchIndex?: unknown; totalBatches?: unknown; totalFiles?: unknown; files?: unknown };
        knowledgeBatchesRef.current.push({
          batchIndex: typeof b.batchIndex === 'number' ? b.batchIndex : 0,
          totalBatches: typeof b.totalBatches === 'number' ? b.totalBatches : 0,
          totalFiles: typeof b.totalFiles === 'number' ? b.totalFiles : 0,
          files: Array.isArray(b.files) ? (b.files as NativePickedFile[]) : [],
        });
      } else if (Array.isArray(batch)) {
        // Backward-compatible: old bridge sends a plain array of files.
        knowledgeBatchesRef.current.push({
          batchIndex: 0,
          totalBatches: 1,
          totalFiles: batch.length,
          files: batch as NativePickedFile[],
        });
      }
    };

    // Async native web-search results: resolve the matching pending Promise.
    win.__kittaOnWebSearchResult = (requestId, jsonPayload) => {
      const pending = nativeSearchPending.current.get(requestId);
      if (!pending) return;
      nativeSearchPending.current.delete(requestId);
      if (pending.signal?.aborted) {
        pending.reject(new DOMException('The operation was aborted.', 'AbortError'));
        return;
      }
      try {
        // Validate payload shape before resolving so callers get clean errors.
        JSON.parse(jsonPayload);
        pending.resolve(jsonPayload);
      } catch (err) {
        pending.reject(new Error('Native web search returned malformed JSON'));
      }
    };

    win.__kittaOnFolderPicked = (jsonPayload: string) => {
      void (async () => {
        try {
          const payload = JSON.parse(jsonPayload) as NativeFolderPayload;
          if (payload.error) {
            if (payload.purpose === 'knowledge') {
              setIndexing({
                active: false,
                current: 0,
                total: 0,
                label: 'Folder selection failed',
                errors: [payload.error],
              });
            } else {
              setWorkspaceNotice(payload.error);
            }
            return;
          }

          const folderTitle = payload.folderName || 'Connected Folder';
          // Knowledge payloads carry file contents in prior batches. Verify
          // that every expected batch arrived before indexing (FIX-05).
          const batchErrors: string[] = [];
          let pickedFiles: NativePickedFile[] = [];
          if (payload.batched) {
            const totalBatches =
              typeof payload.totalBatches === 'number' ? payload.totalBatches : 0;
            const received = knowledgeBatchesRef.current.splice(0);
            const receivedIndices = new Set(received.map((b) => b.batchIndex));
            const missing: number[] = [];
            for (let i = 0; i < totalBatches; i++) {
              if (!receivedIndices.has(i)) missing.push(i);
            }
            if (missing.length > 0) {
              batchErrors.push(
                `Knowledge batch incomplete: ${missing.length} of ${totalBatches} batch(es) missing (indices: ${missing.join(', ')})`,
              );
            }
            pickedFiles = received.flatMap((b) => b.files);
          } else {
            pickedFiles = payload.files || [];
          }

          if (payload.purpose === 'knowledge') {
            indexCancelRef.current = false;
            const errors = [...(payload.skipped || []), ...batchErrors];
            if (payload.unsupportedCount) {
              const sample = (payload.unsupportedSample || []).slice(0, 3).join(', ');
              errors.push(
                `${payload.unsupportedCount} unsupported file type(s) skipped` +
                  (sample ? ` (e.g. ${sample})` : '') + '.',
              );
            }
            const newChunksBySource = new Map<string, KnowledgeChunk[]>();
            // Surface native scan truncation so partial indexes are never
            // presented as complete.
            if (payload.scanComplete === false) {
              const reasons: string[] = [];
              if (payload.fileLimitReached) reasons.push('file-count limit reached');
              if (payload.depthLimitReached) reasons.push('nesting depth limit reached');
              if (payload.payloadLimitReached) reasons.push('size limit reached');
              errors.push(
                `Scan incomplete${reasons.length ? ` (${reasons.join('; ')})` : ''}: ` +
                  `${payload.discoveredCount ?? pickedFiles.length} files discovered, ` +
                  `${payload.skippedCount ?? 0} skipped. Results cover only the scanned portion.`,
              );
            }
            let processedCount = 0;
            setIndexing({
              active: true,
              current: 0,
              total: pickedFiles.length,
              label: `Indexing folder "${folderTitle}"…`,
              errors: [],
            });

            for (let i = 0; i < pickedFiles.length; i++) {
              if (indexCancelRef.current) break;
              const item = pickedFiles[i];
              setIndexing({
                active: true,
                current: i + 1,
                total: pickedFiles.length,
                label: `Indexing ${item.path}`,
                errors: [...errors],
              });
              try {
                const lower = item.name.toLowerCase();
                let text = '';
                let parseWarnings: string[] = [];
                if (item.encoding === 'base64') {
                  const result = await extractTextFromFile(decodeBase64ToFile(item.content, item.name));
                  text = result.text;
                  parseWarnings = result.warnings;
                } else if (lower.endsWith('.html') || lower.endsWith('.htm')) {
                  const result = await extractTextFromFile(new File([item.content], item.name, {type: 'text/html'}));
                  text = result.text;
                  parseWarnings = result.warnings;
                } else {
                  text = normalizeUnicodeText(item.content);
                }
                // Surface LiteParse warnings (e.g. offline PDF fallback) as notices.
                for (const w of parseWarnings) {
                  errors.push(`${item.path}: ${w}`);
                }
                if (!text.trim()) {
                  errors.push(`${item.path}: Empty or unreadable text`);
                  continue;
                }
                processedCount++;
                newChunksBySource.set(item.path, createChunksForDocument(item.path, text));
              } catch (err) {
                errors.push(`${item.path}: ${err instanceof Error ? err.message : String(err)}`);
              }
            }

            const remaining = knowledgeChunksRef.current.filter(
              (c) => !newChunksBySource.has(c.source),
            );
            const added = [...newChunksBySource.values()].flat();
            const persisted = await persistKnowledgeChunks([...remaining, ...added], (message) => {
              errors.push(`Storage: ${message}`);
            });

            setIndexing({
              active: false,
              current: processedCount,
              total: pickedFiles.length,
              label: indexCancelRef.current
                ? `Indexing stopped (${processedCount}/${pickedFiles.length} files processed)`
                : persisted
                  ? payload.scanComplete === false
                    ? `Indexed folder "${folderTitle}" (partial scan)`
                    : `Indexed folder "${folderTitle}"`
                  : `Indexed folder "${folderTitle}" (not saved)`,
              errors,
              persisted,
            });
            return;
          }

          // Workspace folder mode — SAF scans deliver lazy metadata entries;
          // file contents are read on demand in FilesView.
          setWorkspaceNotice('');
          setWorkspaceRoot(null);
          setWorkspaceName(folderTitle);
          setWorkspaceMode('fs-handle');
          knowledgeBatchesRef.current = [];

          const converted: WorkspaceFile[] = [];
          for (const item of pickedFiles) {
            if (item.lazy) {
              converted.push({
                path: item.path,
                name: item.name,
                content: '',
                size: item.size,
                updatedAt: new Date(item.lastModified || Date.now()).toISOString(),
                origin: 'fs-handle',
                lazy: true,
              });
              continue;
            }
            try {
              const lower = item.name.toLowerCase();
              let text = '';
              if (item.encoding === 'base64') {
                const result = await extractTextFromFile(decodeBase64ToFile(item.content, item.name));
                text = result.text;
              } else if (lower.endsWith('.html') || lower.endsWith('.htm')) {
                const result = await extractTextFromFile(new File([item.content], item.name, {type: 'text/html'}));
                text = result.text;
              } else {
                text = normalizeUnicodeText(item.content);
              }
              converted.push({
                path: item.path,
                name: item.name,
                content: text,
                size: item.size,
                updatedAt: new Date(item.lastModified || Date.now()).toISOString(),
                origin: 'fs-handle',
              });
            } catch {
              // Skip unreadable file
            }
          }

          const sortedFiles = converted.sort((a, b) => a.path.localeCompare(b.path));
          setFiles(sortedFiles);
          nativeModelFoldersRef.current = payload.modelFolders || [];
          setLocalPackages(scanModelPackagesFromFiles(sortedFiles, nativeModelFoldersRef.current));
          const assetNote = payload.modelAssetCount
            ? ` ${payload.modelAssetCount} model weight file(s) under models/ were recognized as model assets.`
            : '';
          if (payload.unsupportedCount) {
            const sample = (payload.unsupportedSample || []).slice(0, 3).join(', ');
            setWorkspaceNotice(
              `${payload.unsupportedCount} unsupported file type(s) skipped` +
                (sample ? ` (e.g. ${sample})` : '') + '.' + assetNote,
            );
          } else if (assetNote) {
            setWorkspaceNotice(assetNote.trim());
          } else if (payload.scanComplete === false) {
            const reasons: string[] = [];
            if (payload.fileLimitReached) reasons.push('file-count limit reached');
            if (payload.depthLimitReached) reasons.push('nesting depth limit reached');
            if (payload.payloadLimitReached) reasons.push('size limit reached');
            setWorkspaceNotice(
              `Folder scan incomplete${reasons.length ? ` (${reasons.join('; ')})` : ''}: ` +
                `${payload.discoveredCount ?? pickedFiles.length} files discovered, ` +
                `${payload.skippedCount ?? 0} skipped. ${sortedFiles.length} files loaded.`,
            );
          }
        } catch (err) {
          setWorkspaceNotice(
            `Could not read selected folder: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      })();
    };

    return () => {
      delete win.__kittaOnFolderPicked;
      delete win.__kittaOnKnowledgeBatch;
      delete win.__kittaOnWebSearchResult;
      knowledgeBatchesRef.current = [];
      // Reject any pending native web searches on cleanup.
      for (const [, pending] of nativeSearchPending.current) {
        pending.reject(new Error('Component unmounted'));
      }
      nativeSearchPending.current.clear();
    };
  }, [persistKnowledgeChunks]);

  // Files & Workspace handlers (Strictly folder-only selection)
  const handleConnectFolder = useCallback(async () => {
    setWorkspaceNotice('');
    const bridge = getKittaAndroidBridge();
    if (bridge?.pickFolder) {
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
      setWorkspaceRoot(dir);
      setWorkspaceName(dir.name || 'Connected Folder');
      setWorkspaceMode('fs-handle');

      // Read top-level & nested text/document files safely
      const collected: WorkspaceFile[] = [];
      const MAX_SCAN_FILES = 120;
      const MAX_SCAN_DEPTH = 3;
      let countLimitHit = false;
      let depthLimitHit = false;
      let skippedFiles = 0;
      async function scanDir(handle: FileSystemDirectoryHandle, prefix = '', depth = 0) {
        if (depth > MAX_SCAN_DEPTH) {
          depthLimitHit = true;
          return;
        }
        if (collected.length >= MAX_SCAN_FILES) {
          countLimitHit = true;
          return;
        }
        const iter = (
          handle as unknown as {entries: () => AsyncIterable<[string, FileSystemHandle]>}
        ).entries();
        for await (const [name, entry] of iter) {
          if (collected.length >= MAX_SCAN_FILES) {
            countLimitHit = true;
            break;
          }
          if (name.startsWith('.') || name === 'node_modules' || name === 'dist') continue;
          const rel = prefix ? `${prefix}/${name}` : name;
          if (entry.kind === 'directory') {
            await scanDir(entry as FileSystemDirectoryHandle, rel, depth + 1);
          } else if (isSupportedKnowledgeFile(name)) {
            try {
              const f = await (entry as FileSystemFileHandle).getFile();
              if (f.size <= 2 * 1024 * 1024) {
                const result = await extractTextFromFile(f);
                collected.push({
                  path: rel,
                  name,
                  content: result.text,
                  size: f.size,
                  updatedAt: new Date(f.lastModified).toISOString(),
                  origin: 'fs-handle',
                });
              } else {
                skippedFiles++;
              }
            } catch {
              skippedFiles++;
              // Skip unreadable file
            }
          }
        }
      }

      await scanDir(dir);
      setFiles(collected.sort((a, b) => a.path.localeCompare(b.path)));
      if (countLimitHit || depthLimitHit || skippedFiles > 0) {
        const reasons = [
          countLimitHit ? `file-count limit (${MAX_SCAN_FILES}) reached` : '',
          depthLimitHit ? `nesting deeper than ${MAX_SCAN_DEPTH} levels skipped` : '',
          skippedFiles > 0 ? `${skippedFiles} file(s) skipped (unreadable or over 2 MB)` : '',
        ].filter(Boolean);
        setWorkspaceNotice(
          `Folder scan incomplete: ${reasons.join('; ')}. ${collected.length} files loaded.`,
        );
      }
      const pkgs = await scanLocalWorkspaceModels(dir);
      setLocalPackages(pkgs);
    } catch {
      // User cancelled picker
    }
  }, []);

  const handleImportWorkspaceFiles = useCallback(async (fileList: FileList) => {
    const imported: WorkspaceFile[] = [];
    for (const file of Array.from(fileList)) {
      if (!isSupportedKnowledgeFile(file.name)) continue;
      try {
        const result = await extractTextFromFile(file);
        const relPath =
          (file as File & {webkitRelativePath?: string}).webkitRelativePath || file.name;
        const entry: WorkspaceFile = {
          path: relPath,
          name: file.name,
          content: result.text,
          size: file.size,
          updatedAt: new Date().toISOString(),
          origin: 'vault',
        };
        await saveVaultFile(entry);
        imported.push(entry);
      } catch {
        // Skip unreadable
      }
    }
    if (imported.length > 0) {
      // Imports always land in the device vault — switch the workspace mode so
      // the file list isn't replaced under a stale 'fs-handle' connection.
      if (workspaceMode === 'fs-handle') {
        setWorkspaceMode('vault');
        setWorkspaceRoot(null);
        setWorkspaceName('Kitta Device Vault');
        setWorkspaceNotice('Switched to the device vault — imported files are stored locally on this device.');
      }
      const updated = await loadVaultFiles();
      setFiles(updated);
    }
  }, [workspaceMode]);

  const handleCreateFile = useCallback(async (path: string, content: string) => {
    const name = path.split('/').pop() || path;
    const entry: WorkspaceFile = {
      path,
      name,
      content,
      size: new Blob([content]).size,
      updatedAt: new Date().toISOString(),
      origin: 'vault',
    };
    try {
      await saveVaultFile(entry);
    } catch (err) {
      setWorkspaceNotice(
        `Could not create ${path}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }
    // New files are vault files — keep workspace mode consistent.
    if (workspaceMode === 'fs-handle') {
      setWorkspaceMode('vault');
      setWorkspaceRoot(null);
      setWorkspaceName('Kitta Device Vault');
      setWorkspaceNotice('Switched to the device vault — new files are stored locally on this device.');
    }
    const updated = await loadVaultFiles();
    setFiles(updated);
  }, [workspaceMode]);

  const handleSaveFile = useCallback(
    async (path: string, content: string) => {
      const existing = files.find((f) => f.path === path);
      const bridge = getKittaAndroidBridge();
      let savedToDisk = false;

      if (existing?.origin === 'fs-handle' && bridge?.saveFile) {
        savedToDisk = Boolean(bridge.saveFile(path, content));
      } else if (existing?.origin === 'fs-handle' && workspaceRoot) {
        try {
          const parts = path.split('/');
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

      let updatedFile: WorkspaceFile = {
        path,
        name: path.split('/').pop() || path,
        content,
        size: new Blob([content]).size,
        updatedAt: new Date().toISOString(),
        origin: existing?.origin || 'vault',
      };

      if (updatedFile.origin === 'fs-handle' && !savedToDisk) {
        // The connected folder rejected the write — keep the edit safe by
        // storing a vault copy instead of silently losing it.
        updatedFile = {...updatedFile, origin: 'vault'};
        try {
          await saveVaultFile(updatedFile);
        } catch (err) {
          setWorkspaceNotice(
            `Could not persist ${path}: ${err instanceof Error ? err.message : String(err)}`,
          );
          return;
        }
        setWorkspaceMode('vault');
        setWorkspaceRoot(null);
        setWorkspaceName('Kitta Device Vault');
        setWorkspaceNotice(
          `Could not write to the connected folder — saved "${path}" to the device vault instead.`,
        );
      } else if (updatedFile.origin === 'vault') {
        try {
          await saveVaultFile(updatedFile);
        } catch (err) {
          setWorkspaceNotice(
            `Could not save ${path}: ${err instanceof Error ? err.message : String(err)}`,
          );
          return;
        }
      }
      setFiles((prev) => prev.map((f) => (f.path === path ? updatedFile : f)));

      // Sync file into the knowledge index and wait for IndexedDB to confirm the write.
      const filtered = knowledgeChunksRef.current.filter((c) => c.source !== path);
      const next = [...filtered, ...createChunksForDocument(path, content)];
      await persistKnowledgeChunks(next, (message) => {
        setWorkspaceNotice(
          `File saved, but the knowledge index could not be updated: ${message}`,
        );
      });
    },
    [files, persistKnowledgeChunks, workspaceRoot],
  );

  const handleDeleteFile = useCallback(
    async (path: string) => {
      try {
        await deleteVaultFile(path);
      } catch (err) {
        setWorkspaceNotice(
          `Could not delete ${path}: ${err instanceof Error ? err.message : String(err)}`,
        );
        return;
      }
      setFiles((prev) => prev.filter((f) => f.path !== path));

      const filtered = knowledgeChunksRef.current.filter((c) => c.source !== path);
      if (filtered.length !== knowledgeChunksRef.current.length) {
        await persistKnowledgeChunks(filtered, (message) => {
          setWorkspaceNotice(
            `File deleted, but the knowledge index could not be cleaned up: ${message}`,
          );
        });
      }
    },
    [persistKnowledgeChunks],
  );

  // Project AI grounded Q&A
  const handleAskProject = useCallback(
    async (question: string, activeFile: WorkspaceFile | null) => {
      if (isGenerating) return;
      const hits = searchKnowledgeIndex(knowledgeChunks, question, 6);
      const {context: ragContext, refs} = formatKnowledgeEvidence(hits);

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

  const handleImportKnowledgeFiles = useCallback(async (fileList: FileList) => {
    const list = Array.from(fileList);
    if (!list.length) return;
    indexCancelRef.current = false;

    let discovered = 0;
    let processed = 0;
    const errors: string[] = [];
    const newChunksBySource = new Map<string, KnowledgeChunk[]>();

    setIndexing({
      active: true,
      current: 0,
      total: list.length,
      label: 'Parsing documents with LiteParse…',
      errors: [],
    });

    for (let i = 0; i < list.length; i++) {
      if (indexCancelRef.current) break;
      const file = list[i];
      const rel = (file as File & {webkitRelativePath?: string}).webkitRelativePath || file.name;
      setIndexing({
        active: true,
        current: i + 1,
        total: list.length,
        label: `Indexing ${rel}`,
        errors: [...errors],
      });

      if (!isSupportedKnowledgeFile(file.name)) {
        errors.push(`Unsupported file format: ${file.name}`);
        continue;
      }

      discovered++;
      try {
        const result = await extractTextFromFile(file);
        processed++;
        for (const w of result.warnings) {
          errors.push(`Parsing notice for ${file.name}: ${w}`);
        }
        const chunks = createChunksForDocument(rel, result.text);
        for (const chunk of chunks) {
          const sourceChunks = newChunksBySource.get(chunk.source) || [];
          sourceChunks.push(chunk);
          newChunksBySource.set(chunk.source, sourceChunks);
        }
      } catch (err) {
        errors.push(`Error processing ${file.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // Merge with the existing index: re-imported sources replace their old
    // chunks, everything else is preserved.
    const remaining = knowledgeChunksRef.current.filter(
      (c) => !newChunksBySource.has(c.source),
    );
    const added = [...newChunksBySource.values()].flat();
    const merged = [...remaining, ...added];

    setIndexing({
      active: true,
      current: processed,
      total: list.length,
      label: 'Saving to Knowledge Base…',
      errors,
    });

    // Wait for IndexedDB to confirm the write before reporting completion.
    const persisted = await persistKnowledgeChunks(merged, (message) => {
      errors.push(`Storage: ${message}`);
    });

    setIndexing({
      active: false,
      current: processed,
      total: list.length,
      label: indexCancelRef.current
        ? `Indexing stopped (${processed}/${list.length} files processed)`
        : persisted
          ? `Indexed ${newChunksBySource.size} file(s) into the Knowledge Base`
          : 'Indexing complete (not saved)',
      errors,
    });
  }, [persistKnowledgeChunks]);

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
      });
      return;
    }

    try {
      const dir = await picker();
      indexCancelRef.current = false;
      const errors: string[] = [];
      const scannedFiles: Array<{rel: string; file: File}> = [];
      // Scan-limit tracking so truncated scans are never reported as complete.
      let countLimitHit = false;
      let depthLimitHit = false;
      const MAX_SCAN_FILES = 200;
      const MAX_SCAN_DEPTH = 4;

      async function walk(handle: FileSystemDirectoryHandle, prefix = '', depth = 0) {
        if (depth > MAX_SCAN_DEPTH) {
          depthLimitHit = true;
          return;
        }
        if (scannedFiles.length >= MAX_SCAN_FILES) {
          countLimitHit = true;
          return;
        }
        const iter = (
          handle as unknown as {entries: () => AsyncIterable<[string, FileSystemHandle]>}
        ).entries();
        for await (const [name, entry] of iter) {
          if (scannedFiles.length >= MAX_SCAN_FILES) {
            countLimitHit = true;
            break;
          }
          if (name.startsWith('.') || name === 'node_modules' || name === 'dist' || name === 'build') {
            continue;
          }
          const rel = prefix ? `${prefix}/${name}` : name;
          if (entry.kind === 'directory') {
            await walk(entry as FileSystemDirectoryHandle, rel, depth + 1);
          } else if (isSupportedKnowledgeFile(name)) {
            try {
              const f = await (entry as FileSystemFileHandle).getFile();
              scannedFiles.push({rel, file: f});
            } catch {
              errors.push(`${rel}: Unable to read file`);
            }
          }
        }
      }

      await walk(dir);
      if (countLimitHit || depthLimitHit) {
        errors.push(
          `Scan incomplete: ${[
            countLimitHit ? `file-count limit (${MAX_SCAN_FILES}) reached` : '',
            depthLimitHit ? `nesting deeper than ${MAX_SCAN_DEPTH} levels skipped` : '',
          ]
            .filter(Boolean)
            .join('; ')}. Results cover only the scanned portion.`,
        );
      }
      const newChunksBySource = new Map<string, KnowledgeChunk[]>();
      setIndexing({
        active: true,
        current: 0,
        total: scannedFiles.length,
        label: `Indexing folder "${dir.name}"…`,
        errors: [],
      });

      let processed = 0;
      for (let i = 0; i < scannedFiles.length; i++) {
        if (indexCancelRef.current) break;
        const {rel, file} = scannedFiles[i];
        setIndexing({
          active: true,
          current: i + 1,
          total: scannedFiles.length,
          label: `Indexing ${rel}`,
          errors: [...errors],
        });
        try {
          const result = await extractTextFromFile(file);
          for (const w of result.warnings) {
            errors.push(`Parsing notice for ${rel}: ${w}`);
          }
          if (!result.text.trim()) {
            errors.push(`${rel}: Empty or unreadable text`);
            continue;
          }
          processed++;
          newChunksBySource.set(rel, createChunksForDocument(rel, result.text));
        } catch (err) {
          errors.push(`${rel}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      const remaining = knowledgeChunksRef.current.filter(
        (c) => !newChunksBySource.has(c.source),
      );
      const added = [...newChunksBySource.values()].flat();
      const persisted = await persistKnowledgeChunks([...remaining, ...added], (message) => {
        errors.push(`Storage: ${message}`);
      });

      const truncated = countLimitHit || depthLimitHit;
      setIndexing({
        active: false,
        current: processed,
        total: scannedFiles.length,
        label: indexCancelRef.current
          ? `Indexing stopped (${processed}/${scannedFiles.length} files processed)`
          : persisted
            ? truncated
              ? `Indexed folder "${dir.name}" (partial scan)`
              : `Indexed folder "${dir.name}"`
            : `Indexed folder "${dir.name}" (not saved)`,
        errors,
      });
    } catch {
      // User cancelled picker
    }
  }, [persistKnowledgeChunks]);

  const handleIndexWorkspaceFiles = useCallback(async () => {
    if (!files.length) return;
    const indexable = files.filter((f) => isSupportedKnowledgeFile(f.name));
    if (!indexable.length) return;

    setIndexing({
      active: true,
      current: 0,
      total: indexable.length,
      label: 'Syncing workspace files to Knowledge Base?',
      errors: [],
    });

    const bridge = getKittaAndroidBridge();
    const synced: KnowledgeChunk[] = [];
    const syncedPaths = new Set<string>();
    const errors: string[] = [];

    for (let i = 0; i < indexable.length; i++) {
      const f = indexable[i];
      setIndexing({
        active: true,
        current: i + 1,
        total: indexable.length,
        label: `Syncing ${f.path}`,
        errors: [...errors],
      });
      try {
        let text = f.content;
        if (f.lazy && bridge?.readWorkspaceFile) {
          const parsed = JSON.parse(bridge.readWorkspaceFile(f.path)) as {
            content?: string;
            encoding?: string;
            error?: string;
          };
          if (parsed.error || typeof parsed.content !== 'string') {
            errors.push(`${f.path}: ${parsed.error || 'Unreadable lazy workspace file'}`);
            continue;
          }
          if (parsed.encoding === 'base64') {
            const result = await extractTextFromFile(decodeBase64ToFile(parsed.content, f.name));
            text = result.text;
            for (const w of result.warnings) {
              errors.push(`Parsing notice for ${f.path}: ${w}`);
            }
          } else if (/\.html?$/i.test(f.name)) {
            const result = await extractTextFromFile(new File([parsed.content], f.name, {type: 'text/html'}));
            text = result.text;
            for (const w of result.warnings) {
              errors.push(`Parsing notice for ${f.path}: ${w}`);
            }
          } else {
            text = normalizeUnicodeText(parsed.content);
          }
        }
        if (!text.trim()) continue;
        synced.push(...createChunksForDocument(f.path, text));
        syncedPaths.add(f.path);
      } catch (err) {
        errors.push(`${f.path}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const kept = knowledgeChunksRef.current.filter((c) => !syncedPaths.has(c.source));
    const persisted = await persistKnowledgeChunks([...kept, ...synced], (message) => {
      errors.push(`Storage: ${message}`);
    });

    setIndexing({
      active: false,
      current: syncedPaths.size,
      total: indexable.length,
      label: persisted
        ? `Workspace synced (${syncedPaths.size} document${syncedPaths.size === 1 ? '' : 's'})`
        : 'Workspace synced (not saved)',
      errors,
    });
  }, [files, persistKnowledgeChunks]);

  const handleClearKnowledge = useCallback(async () => {
    const persisted = await persistKnowledgeChunks([], (message) => {
      setIndexing({
        active: false,
        current: 0,
        total: 0,
        label: 'Could not clear the knowledge index',
        errors: [message],
      });
    });
    if (persisted) {
      setIndexing({
        active: false,
        current: 0,
        total: 0,
        label: 'Knowledge index cleared',
        errors: [],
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
      // Compute the next state outside the updater — state updaters must stay
      // pure (React 19 concurrent rendering / StrictMode double-invocation).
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
            onToggleWeb={handleToggleWebSearch}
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
            activeModelId={activeModelId}
            loadingModelId={loadingModelId}
            loadProgress={loadProgress}
            loadStatusText={loadStatusText}
            webGpuAvailable={diagnostics?.webGpuAvailable ?? 'gpu' in navigator}
            webllmSource={diagnostics?.webllmSource || 'ready'}
            workspaceConnected={workspaceMode === 'fs-handle'}
            workspaceRoot={workspaceRoot}
            workspaceModelsDirPresent={files.some((f) => f.path.startsWith('models/'))}
            onLoadModel={handleLoadModel}
            onUnloadModel={handleUnloadModel}
            onClearModelCache={async (modelId) => {
              const removed = await clearModelCache(modelId);
              setLoadStatusText(
                removed > 0
                  ? `Cleared ${removed} cached file(s) for ${modelId}.`
                  : `No cached files found for ${modelId}.`,
              );
            }}
            onRefreshLocalModels={handleRefreshLocalModels}
            onGoToFiles={() => setActiveTab('files')}
          />
        )}

        {activeTab === 'files' && (
          <FilesView
            files={files}
            workspaceMode={workspaceMode}
            workspaceName={workspaceName}
            folderPickerSupported={folderPickerSupported}
            workspaceNotice={workspaceNotice}
            activeModelId={activeModelId}
            isGenerating={isGenerating}
            projectAnswer={projectAnswer}
            onConnectFolder={handleConnectFolder}
            onImportFiles={handleImportWorkspaceFiles}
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
            onRetryIndexing={async () => {
              const persisted = await persistKnowledgeChunks(knowledgeChunks, (message) => {
                setIndexing((prev) => ({
                  ...prev,
                  errors: [...prev.errors, `Storage: ${message}`],
                  persisted: false,
                }));
              });
              if (persisted) {
                setIndexing((prev) => ({
                  ...prev,
                  persisted: true,
                  label: 'Knowledge index saved to device storage',
                }));
              }
            }}
          />
        )}

        {activeTab === 'setup' && (
          <SetupView
            theme={theme}
            webEnabled={webEnabled}
            onToggleWeb={handleToggleWebSearch}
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
