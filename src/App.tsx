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
} from './lib/storage';
import {
  answerLocalTimeQuestion,
  answerSimpleMathQuestion,
  buildContextMessages,
  fitEvidencePrompt,
  needsCurrentWebInfo,
  parseChatCommand,
} from './lib/tools';
import {
  clearWebLLMBrowserCache,
  collectRuntimeDiagnostics,
  getActiveEngine,
  getFullModelCatalog,
  interruptModelGeneration,
  loadModelById,
  loadWebLLMRuntime,
  runModelSanityTest,
  scanLocalWorkspaceModels,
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
}

interface NativeFolderPayload {
  purpose?: string;
  folderName?: string;
  treeUri?: string;
  files?: NativePickedFile[];
  skipped?: string[];
  error?: string;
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
    const saved = localStorage.getItem('kitta_theme');
    if (saved === 'dark' || saved === 'light') return saved;
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });
  const [iconFailed, setIconFailed] = useState(false);

  // Chat state
  const [sessions, setSessions] = useState<ChatSession[]>(() => [createEmptySession()]);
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
  const [loadProgress, setLoadProgress] = useState(0);
  const [loadStatusText, setLoadStatusText] = useState('');
  const [localPackages, setLocalPackages] = useState<LocalModelPackage[]>([]);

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
  const [diagnostics, setDiagnostics] = useState<RuntimeDiagnostics | null>(null);

  // Sync Tailwind dark class on <html>
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    localStorage.setItem('kitta_theme', theme);
  }, [theme]);

  const refreshDiagnostics = useCallback(async () => {
    const diag = await collectRuntimeDiagnostics();
    setDiagnostics(diag);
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

      setFiles(loadedFiles);

      // Automatically seed knowledge index from starter workspace files if index is empty
      if (loadedChunks.length === 0 && loadedFiles.length > 0) {
        const seeded = loadedFiles.flatMap((f) => createChunksForDocument(f.path, f.content));
        setKnowledgeChunks(seeded);
        await saveKnowledgeChunks(seeded);
      } else {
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
  }, [refreshDiagnostics]);

  // Persist sessions cleanly whenever they update
  useEffect(() => {
    if (sessions.length > 0) {
      void saveSessions(sessions);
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
      try {
        const res = await fetch('/api/web-search', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            query,
            topic: webSettings.topic,
            depth: webSettings.depth,
          }),
          signal,
        });
        if (res.ok) {
          return (await res.json()) as {answer: string; results: WebSource[]};
        }
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') throw err;
        // Fall through to standalone direct public web synthesis (for standalone Android/iOS APK)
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

      const results: WebSource[] = hits.map((h) => ({
        title: `${h.title} — Wikipedia (${lang.toUpperCase()})`,
        url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(h.title.replace(/ /g, '_'))}`,
        content: strip(h.snippet),
      }));

      return {
        answer: hits[0] ? `${hits[0].title}: ${strip(hits[0].snippet)}` : '',
        results,
      };
    },
    [webSettings.depth, webSettings.topic],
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
            : webEnabled && needsCurrentWebInfo(cleanText);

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
            const formatted = formatKnowledgeEvidence(hits);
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
            updateActiveSessionMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? {...m, content: partial} : m)),
            );
          },
        });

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

          const refined = await streamLocalCompletion({
            messages: refineMessages,
            genSettings: {
              ...genSettings,
              temperature: Math.min(genSettings.temperature, 0.12),
            },
            signal: controller.signal,
            onDelta: (partial) => {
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
        const message = isAbort
          ? 'Generation cancelled.'
          : `Error: ${err instanceof Error ? err.message : String(err)}`;
        updateActiveSessionMessages((prev) => [
          ...prev,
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
  const handleLoadModel = useCallback(
    async (modelId: string) => {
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
      } finally {
        setLoadingModelId(null);
      }
    },
    [genSettings.contextLimit, refreshDiagnostics, workspaceRoot],
  );

  const handleUnloadModel = useCallback(async () => {
    await unloadModel();
    setActiveModelId(null);
  }, []);

  const handleRefreshLocalModels = useCallback(async () => {
    const pkgs = await scanLocalWorkspaceModels(workspaceRoot);
    setLocalPackages(pkgs);
  }, [workspaceRoot]);

  // Receive Android SAF folder selection results (ACTION_OPEN_DOCUMENT_TREE)
  useEffect(() => {
    const win = window as unknown as {
      __kittaOnFolderPicked?: (jsonPayload: string) => void;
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

          const pickedFiles = payload.files || [];
          const folderTitle = payload.folderName || 'Connected Folder';

          if (payload.purpose === 'knowledge') {
            indexCancelRef.current = false;
            const errors = [...(payload.skipped || [])];
            const newChunksBySource = new Map<string, KnowledgeChunk[]>();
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
                if (item.encoding === 'base64') {
                  text = await extractTextFromFile(decodeBase64ToFile(item.content, item.name));
                } else if (lower.endsWith('.html') || lower.endsWith('.htm')) {
                  text = await extractTextFromFile(new File([item.content], item.name, {type: 'text/html'}));
                } else {
                  text = normalizeUnicodeText(item.content);
                }
                if (!text.trim()) {
                  errors.push(`${item.path}: Empty or unreadable text`);
                  continue;
                }
                newChunksBySource.set(item.path, createChunksForDocument(item.path, text));
              } catch (err) {
                errors.push(`${item.path}: ${err instanceof Error ? err.message : String(err)}`);
              }
            }

            setKnowledgeChunks((prev) => {
              const remaining = prev.filter((c) => !newChunksBySource.has(c.source));
              const added = [...newChunksBySource.values()].flat();
              const merged = [...remaining, ...added];
              void saveKnowledgeChunks(merged);
              return merged;
            });

            setIndexing({
              active: false,
              current: pickedFiles.length,
              total: pickedFiles.length,
              label: indexCancelRef.current
                ? 'Indexing stopped'
                : `Indexed folder "${folderTitle}"`,
              errors,
            });
            return;
          }

          // Workspace folder mode
          setWorkspaceNotice('');
          setWorkspaceRoot(null);
          setWorkspaceName(folderTitle);
          setWorkspaceMode('fs-handle');

          const converted: WorkspaceFile[] = [];
          for (const item of pickedFiles) {
            try {
              const lower = item.name.toLowerCase();
              let text = '';
              if (item.encoding === 'base64') {
                text = await extractTextFromFile(decodeBase64ToFile(item.content, item.name));
              } else if (lower.endsWith('.html') || lower.endsWith('.htm')) {
                text = await extractTextFromFile(new File([item.content], item.name, {type: 'text/html'}));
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

          setFiles(converted.sort((a, b) => a.path.localeCompare(b.path)));
        } catch (err) {
          setWorkspaceNotice(
            `Could not read selected folder: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      })();
    };

    return () => {
      delete win.__kittaOnFolderPicked;
    };
  }, []);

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
      async function scanDir(handle: FileSystemDirectoryHandle, prefix = '', depth = 0) {
        if (depth > 3 || collected.length >= 120) return;
        const iter = (
          handle as unknown as {entries: () => AsyncIterable<[string, FileSystemHandle]>}
        ).entries();
        for await (const [name, entry] of iter) {
          if (name.startsWith('.') || name === 'node_modules' || name === 'dist') continue;
          const rel = prefix ? `${prefix}/${name}` : name;
          if (entry.kind === 'directory') {
            await scanDir(entry as FileSystemDirectoryHandle, rel, depth + 1);
          } else if (isSupportedKnowledgeFile(name)) {
            try {
              const f = await (entry as FileSystemFileHandle).getFile();
              if (f.size <= 2 * 1024 * 1024) {
                const text = await extractTextFromFile(f);
                collected.push({
                  path: rel,
                  name,
                  content: text,
                  size: f.size,
                  updatedAt: new Date(f.lastModified).toISOString(),
                  origin: 'fs-handle',
                });
              }
            } catch {
              // Skip unreadable file
            }
          }
        }
      }

      await scanDir(dir);
      setFiles(collected.sort((a, b) => a.path.localeCompare(b.path)));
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
        const text = await extractTextFromFile(file);
        const relPath =
          (file as File & {webkitRelativePath?: string}).webkitRelativePath || file.name;
        const entry: WorkspaceFile = {
          path: relPath,
          name: file.name,
          content: text,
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
      const updated = await loadVaultFiles();
      setFiles(updated);
    }
  }, []);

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
    await saveVaultFile(entry);
    const updated = await loadVaultFiles();
    setFiles(updated);
  }, []);

  const handleSaveFile = useCallback(
    async (path: string, content: string) => {
      const existing = files.find((f) => f.path === path);
      const bridge = getKittaAndroidBridge();
      if (existing?.origin === 'fs-handle' && bridge?.saveFile) {
        bridge.saveFile(path, content);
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
        } catch {
          // Fallback to vault copy
        }
      }

      const updatedFile: WorkspaceFile = {
        path,
        name: path.split('/').pop() || path,
        content,
        size: new Blob([content]).size,
        updatedAt: new Date().toISOString(),
        origin: existing?.origin || 'vault',
      };
      if (updatedFile.origin === 'vault') {
        await saveVaultFile(updatedFile);
      }
      setFiles((prev) => prev.map((f) => (f.path === path ? updatedFile : f)));

      // Sync file into knowledge index seamlessly
      setKnowledgeChunks((prev) => {
        const filtered = prev.filter((c) => c.source !== path);
        const next = [...filtered, ...createChunksForDocument(path, content)];
        void saveKnowledgeChunks(next);
        return next;
      });
    },
    [files, workspaceRoot],
  );

  const handleDeleteFile = useCallback(async (path: string) => {
    await deleteVaultFile(path);
    setFiles((prev) => prev.filter((f) => f.path !== path));
  }, []);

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

  // Knowledge Base indexing (LiteParse Kannada/Devanagari/English)
  const handleImportKnowledgeFiles = useCallback(async (fileList: FileList) => {
    const list = Array.from(fileList);
    if (!list.length) return;
    indexCancelRef.current = false;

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
        errors.push(`${rel}: Unsupported format`);
        continue;
      }

      try {
        const text = await extractTextFromFile(file);
        if (!text.trim()) {
          errors.push(`${rel}: Empty or unreadable text`);
          continue;
        }
        newChunksBySource.set(rel, createChunksForDocument(rel, text));
      } catch (err) {
        errors.push(`${rel}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    setKnowledgeChunks((prev) => {
      const remaining = prev.filter((c) => !newChunksBySource.has(c.source));
      const added = [...newChunksBySource.values()].flat();
      const merged = [...remaining, ...added];
      void saveKnowledgeChunks(merged);
      return merged;
    });

    setIndexing({
      active: false,
      current: list.length,
      total: list.length,
      label: indexCancelRef.current ? 'Indexing stopped' : 'Indexing complete',
      errors,
    });
  }, []);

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

      async function walk(handle: FileSystemDirectoryHandle, prefix = '', depth = 0) {
        if (depth > 4 || scannedFiles.length >= 200) return;
        const iter = (
          handle as unknown as {entries: () => AsyncIterable<[string, FileSystemHandle]>}
        ).entries();
        for await (const [name, entry] of iter) {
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
      const newChunksBySource = new Map<string, KnowledgeChunk[]>();
      setIndexing({
        active: true,
        current: 0,
        total: scannedFiles.length,
        label: `Indexing folder "${dir.name}"…`,
        errors: [],
      });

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
          const text = await extractTextFromFile(file);
          if (!text.trim()) {
            errors.push(`${rel}: Empty or unreadable text`);
            continue;
          }
          newChunksBySource.set(rel, createChunksForDocument(rel, text));
        } catch (err) {
          errors.push(`${rel}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      setKnowledgeChunks((prev) => {
        const remaining = prev.filter((c) => !newChunksBySource.has(c.source));
        const added = [...newChunksBySource.values()].flat();
        const merged = [...remaining, ...added];
        void saveKnowledgeChunks(merged);
        return merged;
      });

      setIndexing({
        active: false,
        current: scannedFiles.length,
        total: scannedFiles.length,
        label: indexCancelRef.current ? 'Indexing stopped' : `Indexed folder "${dir.name}"`,
        errors,
      });
    } catch {
      // User cancelled picker
    }
  }, []);

  const handleIndexWorkspaceFiles = useCallback(async () => {
    if (!files.length) return;
    setIndexing({
      active: true,
      current: 0,
      total: files.length,
      label: 'Syncing workspace files to Knowledge Base…',
      errors: [],
    });

    const synced = files.flatMap((f) => createChunksForDocument(f.path, f.content));
    setKnowledgeChunks((prev) => {
      const wsPaths = new Set(files.map((f) => f.path));
      const kept = prev.filter((c) => !wsPaths.has(c.source));
      const merged = [...kept, ...synced];
      void saveKnowledgeChunks(merged);
      return merged;
    });

    setIndexing({
      active: false,
      current: files.length,
      total: files.length,
      label: 'Workspace synced',
      errors: [],
    });
  }, [files]);

  const handleClearKnowledge = useCallback(async () => {
    setKnowledgeChunks([]);
    await saveKnowledgeChunks([]);
  }, []);

  const handleNewChat = useCallback(() => {
    const fresh = createEmptySession();
    setSessions((prev) => [fresh, ...prev]);
    setActiveSessionId(fresh.id);
  }, []);

  const handleDeleteSession = useCallback(
    (id: string) => {
      setSessions((prev) => {
        const filtered = prev.filter((s) => s.id !== id);
        if (filtered.length === 0) {
          const fresh = createEmptySession();
          setActiveSessionId(fresh.id);
          return [fresh];
        }
        if (activeSessionId === id) {
          setActiveSessionId(filtered[0].id);
        }
        return filtered;
      });
    },
    [activeSessionId],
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
            activeModelId={activeModelId}
            loadingModelId={loadingModelId}
            loadProgress={loadProgress}
            loadStatusText={loadStatusText}
            webGpuAvailable={diagnostics?.webGpuAvailable ?? 'gpu' in navigator}
            webllmSource={diagnostics?.webllmSource || 'ready'}
            workspaceConnected={workspaceMode === 'fs-handle'}
            onLoadModel={handleLoadModel}
            onUnloadModel={handleUnloadModel}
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
