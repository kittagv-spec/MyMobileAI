import React, {useEffect, useRef, useState} from 'react';
import {
  ArrowUp,
  BookOpen,
  Check,
  Copy,
  Download,
  ExternalLink,
  Globe,
  History,
  Plus,
  ShieldCheck,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {getKittaAndroidBridge} from '../hooks/usePWAInstall';
import {buildChatExportFilename, formatSessionAsMarkdown, sanitizeHttpUrl} from '../lib/tools';
import type {ChatMessage, ChatSession, WebSource} from '../types';
import {MarkdownMessage} from './MarkdownMessage';

interface ChatViewProps {
  sessions: ChatSession[];
  activeSession: ChatSession;
  activeModelId: string | null;
  isGenerating: boolean;
  generationStage: string;
  webEnabled: boolean;
  docsEnabled: boolean;
  deepVerifyEnabled: boolean;
  knowledgeCount: number;
  onToggleWeb: () => void;
  onToggleDocs: () => void;
  onToggleDeepVerify: () => void;
  onSend: (text: string) => Promise<void>;
  onStop: () => void;
  onNewChat: () => void;
  onSelectSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
  onOpenModels: () => void;
  historyOpen: boolean;
  onSetHistoryOpen: (open: boolean) => void;
}

const STARTER_PROMPTS = [
  {
    title: 'Kannada (ಕನ್ನಡ) Web Synthesis',
    prompt: '/web ಕರ್ನಾಟಕದ ಇತಿಹಾಸ ಮತ್ತು ಸಂಸ್ಕೃತಿಯ ಪ್ರಮುಖ ಅಂಶಗಳು ಯಾವುವು?',
  },
  {
    title: 'Devanagari (देवनागरी) Math & Reasoning',
    prompt: '(२५० * १८) + १५%',
  },
  {
    title: 'Deep Engineering Design',
    prompt: 'Design a clean offline-first sync strategy for a mobile note-taking app with conflict resolution.',
  },
  {
    title: 'Instant Kannada Time',
    prompt: 'ಈಗ ಸಮಯ ಎಷ್ಟು?',
  },
];

const MODE_LABELS: Record<string, string> = {
  'local-llm': 'On-Device WebGPU',
  'web-synthesis': 'Web Synthesis',
  'instant-tool': 'Instant Local Tool',
  system: 'Notice',
};

const SourcesAccordion: React.FC<{sources: WebSource[]}> = ({sources}) => {
  const [open, setOpen] = useState(false);
  if (!sources.length) return null;

  return (
    <div className="mt-3 pt-3 border-t border-slate-200/80 dark:border-slate-800">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline min-h-[32px] inline-flex items-center gap-1.5"
      >
        <Globe className="w-3.5 h-3.5" />
        <span>
          {open ? 'Hide' : 'View'} {sources.length} web {sources.length === 1 ? 'source' : 'sources'}
        </span>
      </button>

      {open && (
        <div className="mt-2 space-y-2.5">
          {sources.map((src, idx) => {
            const safeUrl = sanitizeHttpUrl(src.url);
            return (
              <div
                key={`${src.url}-${idx}`}
                className="text-xs p-2.5 rounded-xl bg-slate-50 dark:bg-[#0D1016] border border-slate-200/80 dark:border-slate-800/80"
              >
                <div className="flex items-start justify-between gap-2">
                  {safeUrl ? (
                    <a
                      href={safeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-medium text-slate-900 dark:text-slate-100 hover:text-teal-700 dark:hover:text-teal-400 inline-flex items-center gap-1.5 leading-snug"
                    >
                      <span className="font-mono text-teal-700 dark:text-teal-400">[W{idx + 1}]</span>
                      <span>{src.title}</span>
                      <ExternalLink className="w-3 h-3 shrink-0 opacity-60" />
                    </a>
                  ) : (
                    <span className="font-medium text-slate-900 dark:text-slate-100 inline-flex items-center gap-1.5 leading-snug">
                      <span className="font-mono text-teal-700 dark:text-teal-400">[W{idx + 1}]</span>
                      <span>{src.title}</span>
                    </span>
                  )}
                </div>
                {src.content && (
                  <p className="mt-1 text-slate-600 dark:text-slate-400 line-clamp-2 leading-relaxed">
                    {src.content}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export const ChatView: React.FC<ChatViewProps> = ({
  sessions,
  activeSession,
  activeModelId,
  isGenerating,
  generationStage,
  webEnabled,
  docsEnabled,
  deepVerifyEnabled,
  knowledgeCount,
  onToggleWeb,
  onToggleDocs,
  onToggleDeepVerify,
  onSend,
  onStop,
  onNewChat,
  onSelectSession,
  onDeleteSession,
  onOpenModels,
  historyOpen,
  onSetHistoryOpen,
}) => {
  const [input, setInput] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({behavior: 'smooth', block: 'end'});
  }, [activeSession.messages.length, activeSession.messages[activeSession.messages.length - 1]?.content]);

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (isGenerating) {
      onStop();
      return;
    }
    const trimmed = input.trim();
    if (!trimmed) return;
    setInput('');
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
    await onSend(trimmed);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const handleCopyMessage = async (msg: ChatMessage) => {
    try {
      await navigator.clipboard.writeText(msg.content);
      setCopiedId(msg.id);
      setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleDownloadChatMarkdown = () => {
    if (!activeSession.messages.length) return;
    const markdown = formatSessionAsMarkdown(activeSession);
    const filename = buildChatExportFilename(activeSession);
    const bridge = getKittaAndroidBridge();
    if (bridge?.saveExportedFile?.(filename, 'text/markdown', markdown)) {
      return;
    }
    const blob = new Blob([markdown], {type: 'text/markdown;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleExportSession = () => {
    const blob = new Blob([JSON.stringify(activeSession, null, 2)], {type: 'application/json'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kitta-chat-${activeSession.id}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="flex h-full min-h-0 relative">
      {/* Main Chat Column */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        {/* Sub-toolbar */}
        <div className="flex items-center justify-between gap-3 px-4 lg:px-6 py-2.5 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/70 dark:bg-[#11141B]/70 backdrop-blur-sm shrink-0">
          <div className="flex items-center gap-2 min-w-0 text-xs text-slate-600 dark:text-slate-400 truncate">
            <span className="font-medium text-slate-900 dark:text-slate-100 truncate">
              {activeModelId ? activeModelId.replace(/-MLC$/i, '') : 'Instant Tool & Web Mode'}
            </span>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={onOpenModels}
              className="text-teal-700 dark:text-teal-400 font-medium hover:underline whitespace-nowrap shrink-0"
            >
              {activeModelId ? 'Switch model' : 'Load local GPU model'}
            </button>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleDownloadChatMarkdown}
              disabled={activeSession.messages.length === 0}
              title="Download conversation history as Markdown (.md)"
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 min-h-[36px] rounded-lg text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">Download Chat</span>
            </button>
            <button
              type="button"
              onClick={onNewChat}
              disabled={isGenerating}
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 min-h-[36px] rounded-lg text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">New chat</span>
            </button>
            <button
              type="button"
              onClick={() => onSetHistoryOpen(!historyOpen)}
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 min-h-[36px] rounded-lg text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              <History className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">History</span>
              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                ({sessions.length})
              </span>
            </button>
          </div>
        </div>

        {/* Messages Feed */}
        <div className="flex-1 overflow-y-auto px-4 lg:px-8 py-6">
          <div className="max-w-3xl mx-auto space-y-5">
            {activeSession.messages.length === 0 ? (
              <div className="py-8 sm:py-14">
                <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
                  Precision local AI, built for mobile.
                </h1>
                <p className="mt-2.5 text-sm sm:text-[15px] text-slate-600 dark:text-slate-400 max-w-xl leading-relaxed">
                  Kitta prioritizes verified, well-structured answers over haste. Run on-device WebGPU
                  models offline, ground responses in your local Knowledge Base, or synthesize live web
                  sources.
                </p>

                <div className="mt-7 grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {STARTER_PROMPTS.map((item) => (
                    <button
                      key={item.title}
                      type="button"
                      onClick={() => void onSend(item.prompt)}
                      className="text-left p-4 rounded-2xl bg-white dark:bg-[#14171F] border border-slate-200/90 dark:border-slate-800 hover:border-teal-600/50 dark:hover:border-teal-500/50 transition-colors group min-h-[76px]"
                    >
                      <div className="text-xs font-semibold text-teal-700 dark:text-teal-400">
                        {item.title}
                      </div>
                      <div className="mt-1 text-sm text-slate-700 dark:text-slate-300 line-clamp-2 group-hover:text-slate-950 dark:group-hover:text-white">
                        {item.prompt}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              activeSession.messages.map((msg) => {
                const isUser = msg.role === 'user';
                const isSystem = msg.role === 'system';

                if (isSystem) {
                  return (
                    <div
                      key={msg.id}
                      className="text-xs text-slate-600 dark:text-slate-400 bg-slate-100/80 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-800 rounded-xl px-3.5 py-2.5"
                    >
                      {msg.content}
                    </div>
                  );
                }

                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`max-w-[92%] sm:max-w-[86%] rounded-2xl px-4 py-3.5 ${
                        isUser
                          ? 'bg-slate-900 text-white dark:bg-teal-700 dark:text-white'
                          : 'bg-white dark:bg-[#14171F] border border-slate-200/90 dark:border-slate-800 text-slate-800 dark:text-slate-100'
                      }`}
                    >
                      {isUser ? (
                        <div className="text-[15px] leading-relaxed whitespace-pre-wrap break-words">
                          {msg.content}
                        </div>
                      ) : (
                        <>
                          <MarkdownMessage content={msg.content || '…'} />
                          {msg.knowledgeRefs && msg.knowledgeRefs.length > 0 && (
                            <div className="mt-3 pt-2.5 border-t border-slate-200/80 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                              <span className="font-medium text-slate-700 dark:text-slate-300">
                                Local knowledge:{' '}
                              </span>
                              {msg.knowledgeRefs.map((ref, idx) => (
                                <span key={ref.label}>
                                  {idx > 0 ? ' · ' : ''}
                                  <span className="font-mono text-teal-700 dark:text-teal-400">
                                    [{ref.label}]
                                  </span>{' '}
                                  {ref.source}
                                </span>
                              ))}
                            </div>
                          )}
                          {msg.sources && msg.sources.length > 0 && (
                            <SourcesAccordion sources={msg.sources} />
                          )}
                        </>
                      )}
                    </div>

                    {/* Clean unboxed metadata row */}
                    <div className="mt-1.5 px-1 flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                      <span>
                        {new Date(msg.createdAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                      {!isUser && msg.mode && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{MODE_LABELS[msg.mode] || msg.mode}</span>
                        </>
                      )}
                      {!isUser && typeof msg.latencyMs === 'number' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">
                            {msg.latencyMs < 1000
                              ? `${msg.latencyMs} ms`
                              : `${(msg.latencyMs / 1000).toFixed(1)} s`}
                          </span>
                        </>
                      )}
                      {!isUser && msg.content && (
                        <>
                          <span aria-hidden="true">·</span>
                          <button
                            type="button"
                            onClick={() => void handleCopyMessage(msg)}
                            className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-200 transition-colors"
                          >
                            {copiedId === msg.id ? (
                              <>
                                <Check className="w-3 h-3 text-teal-600 dark:text-teal-400" />
                                <span>Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                <span>Copy</span>
                              </>
                            )}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })
            )}

            {isGenerating && generationStage && (
              <div className="text-xs font-medium text-teal-700 dark:text-teal-400 px-1">
                {generationStage}
              </div>
            )}

            <div ref={endRef} />
          </div>
        </div>

        {/* Thumb-zone Composer */}
        <div className="shrink-0 border-t border-slate-200/80 dark:border-slate-800/80 bg-white/95 dark:bg-[#11141B]/95 backdrop-blur-md px-3 sm:px-6 py-3">
          <form onSubmit={handleSubmit} className="max-w-3xl mx-auto">
            {/* Mode Toggle Strip (Interactive functional controls) */}
            <div className="flex items-center gap-1.5 mb-2 overflow-x-auto pb-0.5">
              <button
                type="button"
                aria-pressed={deepVerifyEnabled}
                onClick={onToggleDeepVerify}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[34px] rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 border ${
                  deepVerifyEnabled
                    ? 'bg-teal-700 text-white border-teal-700 dark:bg-teal-600 dark:border-teal-600'
                    : 'bg-slate-50 dark:bg-[#181C26] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Deep Quality</span>
              </button>

              <button
                type="button"
                aria-pressed={webEnabled}
                onClick={onToggleWeb}
                title={
                  webEnabled
                    ? 'Web Search is ON for messages (use /local to skip)'
                    : 'Web Search is OFF (use /web to search)'
                }
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[34px] rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 border ${
                  webEnabled
                    ? 'bg-teal-700 text-white border-teal-700 dark:bg-teal-600 dark:border-teal-600'
                    : 'bg-slate-50 dark:bg-[#181C26] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Globe className="w-3.5 h-3.5" />
                <span>{webEnabled ? 'Web Search: ON' : 'Web Search: OFF'}</span>
              </button>

              <button
                type="button"
                aria-pressed={docsEnabled}
                onClick={onToggleDocs}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[34px] rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 border ${
                  docsEnabled
                    ? 'bg-teal-700 text-white border-teal-700 dark:bg-teal-600 dark:border-teal-600'
                    : 'bg-slate-50 dark:bg-[#181C26] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>Knowledge ({knowledgeCount})</span>
              </button>
            </div>

            <div className="flex items-end gap-2 bg-slate-50 dark:bg-[#0B0D11] border border-slate-200 dark:border-slate-800 rounded-2xl p-1.5 focus-within:border-teal-600 dark:focus-within:border-teal-500 transition-colors">
              <textarea
                ref={textareaRef}
                rows={1}
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  e.target.style.height = 'auto';
                  e.target.style.height = `${Math.min(e.target.scrollHeight, 140)}px`;
                }}
                onKeyDown={handleKeyDown}
                placeholder={
                  activeModelId
                    ? 'Ask Kitta… (/web or /local)'
                    : 'Ask math, time, /web, or load a model…'
                }
                className="flex-1 bg-transparent px-3 py-2.5 text-[15px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 resize-none focus:outline-none max-h-[140px]"
              />
              <button
                type="submit"
                aria-label={isGenerating ? 'Stop generation' : 'Send message'}
                disabled={!isGenerating && !input.trim()}
                className={`min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center transition-colors shrink-0 ${
                  isGenerating
                    ? 'bg-rose-600 hover:bg-rose-700 text-white'
                    : 'bg-teal-700 hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500 text-white disabled:opacity-40'
                }`}
              >
                {isGenerating ? <Square className="w-4 h-4 fill-current" /> : <ArrowUp className="w-5 h-5" />}
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* Chat History Side Panel (Desktop) / Bottom Sheet (Mobile) */}
      {historyOpen && (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/40 backdrop-blur-xs lg:hidden"
            onClick={() => onSetHistoryOpen(false)}
          />
          <aside className="fixed bottom-0 left-0 right-0 z-50 max-h-[78vh] rounded-t-3xl lg:rounded-none lg:static lg:max-h-none lg:w-80 bg-white dark:bg-[#14171F] border-t lg:border-t-0 lg:border-l border-slate-200 dark:border-slate-800 flex flex-col shadow-2xl lg:shadow-none pb-safe">
            <div className="w-10 h-1.5 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto mt-3 lg:hidden" />
            <div className="flex items-center justify-between px-4 py-3.5 border-b border-slate-200/80 dark:border-slate-800">
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">Chat History</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">Saved locally on this device</p>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleExportSession}
                  title="Export active chat JSON"
                  className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Download className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onSetHistoryOpen(false)}
                  aria-label="Close history"
                  className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-3 border-b border-slate-200/80 dark:border-slate-800">
              <button
                type="button"
                disabled={isGenerating}
                onClick={() => {
                  onNewChat();
                  onSetHistoryOpen(false);
                }}
                className="w-full min-h-[44px] rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-sm font-medium inline-flex items-center justify-center gap-2 hover:opacity-90 disabled:opacity-40 transition-opacity"
              >
                <Plus className="w-4 h-4" />
                <span>Start New Chat</span>
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {sessions.map((s) => {
                const isActive = s.id === activeSession.id;
                return (
                  <div
                    key={s.id}
                    className={`flex items-center gap-2 rounded-xl px-3 py-2.5 transition-colors ${
                      isActive
                        ? 'bg-teal-50 dark:bg-teal-950/50 text-teal-950 dark:text-teal-100'
                        : 'hover:bg-slate-100 dark:hover:bg-slate-800/70 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <button
                      type="button"
                      disabled={isGenerating && !isActive}
                      onClick={() => {
                        onSelectSession(s.id);
                        onSetHistoryOpen(false);
                      }}
                      className="flex-1 text-left min-w-0 disabled:opacity-50"
                    >
                      <div className="text-sm font-medium truncate">{s.title || 'Untitled chat'}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                        {s.messages.length} messages ·{' '}
                        {new Date(s.updatedAt).toLocaleDateString(undefined, {
                          month: 'short',
                          day: 'numeric',
                        })}
                      </div>
                    </button>
                    {sessions.length > 1 && (
                      <button
                        type="button"
                        disabled={isGenerating}
                        onClick={() => onDeleteSession(s.id)}
                        aria-label="Delete session"
                        className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-30"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </aside>
        </>
      )}
    </div>
  );
};
