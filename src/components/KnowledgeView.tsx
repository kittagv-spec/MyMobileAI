import React, {useMemo, useRef, useState} from 'react';
import {
  AlertCircle,
  BookOpen,
  FileUp,
  FolderPlus,
  RefreshCw,
  Search,
  Square,
  Trash2,
} from 'lucide-react';
import {detectScripts} from '../lib/liteparse';
import {searchKnowledgeIndex} from '../lib/knowledge';
import type {IndexingProgress, KnowledgeChunk} from '../types';

interface KnowledgeViewProps {
  chunks: KnowledgeChunk[];
  indexing: IndexingProgress;
  onImportFiles: (files: FileList) => Promise<void>;
  onAddFolder: () => Promise<void>;
  onIndexWorkspace: () => Promise<void>;
  onStopIndexing: () => void;
  onClearIndex: () => Promise<void>;
  onRetryIndexing?: () => void;
}

export const KnowledgeView: React.FC<KnowledgeViewProps> = ({
  chunks,
  indexing,
  onImportFiles,
  onAddFolder,
  onIndexWorkspace,
  onStopIndexing,
  onClearIndex,
  onRetryIndexing,
}) => {
  const [query, setQuery] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const filesInputRef = useRef<HTMLInputElement | null>(null);

  const documentCount = useMemo(() => new Set(chunks.map((c) => c.source)).size, [chunks]);

  const detectedScripts = useMemo(() => {
    const sample = chunks
      .slice(0, 40)
      .map((c) => c.text.slice(0, 300))
      .join(' ');
    return detectScripts(sample).filter((s) => s !== 'Multilingual');
  }, [chunks]);

  const hits = useMemo(() => {
    if (!query.trim()) return [];
    return searchKnowledgeIndex(chunks, query, 8);
  }, [chunks, query]);

  return (
    <div className="h-full overflow-y-auto px-4 lg:px-8 py-6">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Local Knowledge Base
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400 tabular-nums">
              {documentCount} {documentCount === 1 ? 'document' : 'documents'} · {chunks.length}{' '}
              indexed chunks · LiteParse Unicode ({detectedScripts.join(', ') || 'English, Kannada, Devanagari'})
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Multi-file picker (iOS Safari, Android, Desktop) */}
            <input
              ref={filesInputRef}
              type="file"
              multiple
              accept=".txt,.md,.markdown,.pdf,.docx,.xlsx,.csv,.tsv,.json,.html,.htm,.xml,.yaml,.yml,.js,.ts,.tsx,.py,.java,.kt,.swift,.sql,.log"
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  void onImportFiles(e.target.files);
                  e.target.value = '';
                }
              }}
            />

            <button
              type="button"
              disabled={indexing.active}
              onClick={() => filesInputRef.current?.click()}
              className="inline-flex items-center gap-2 px-4 py-2.5 min-h-[44px] rounded-xl bg-teal-700 dark:bg-teal-600 text-white text-sm font-medium hover:opacity-90 disabled:opacity-40 whitespace-nowrap"
            >
              <FileUp className="w-4 h-4" />
              <span>Add files</span>
            </button>

            <button
              type="button"
              disabled={indexing.active}
              onClick={() => void onAddFolder()}
              className="inline-flex items-center gap-2 px-4 py-2.5 min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#14171F] text-sm font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
            >
              <FolderPlus className="w-4 h-4" />
              <span>Add folder</span>
            </button>

            <button
              type="button"
              disabled={indexing.active}
              onClick={() => void onIndexWorkspace()}
              className="inline-flex items-center gap-2 px-3.5 py-2.5 min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#14171F] text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
            >
              <RefreshCw className="w-4 h-4" />
              <span>Sync workspace</span>
            </button>
          </div>
        </div>

        {/* Active Indexing Progress */}
        {indexing.active && (
          <div className="p-5 rounded-2xl bg-white dark:bg-[#14171F] border border-teal-600/40 dark:border-teal-500/40">
            <div className="flex items-center justify-between gap-3">
              <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                {indexing.label || 'Indexing documents with LiteParse…'}
              </div>
              <button
                type="button"
                onClick={onStopIndexing}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-lg bg-rose-600 text-white text-xs font-medium shrink-0"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                <span>Stop</span>
              </button>
            </div>
            <div className="mt-3 h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-teal-600 dark:bg-teal-500 transition-all duration-150"
                style={{
                  width: `${
                    indexing.total > 0
                      ? Math.max(4, Math.round((indexing.current / indexing.total) * 100))
                      : 15
                  }%`,
                }}
              />
            </div>
            <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              {indexing.current} / {indexing.total} files processed
            </div>
          </div>
        )}

        {/* Persistence status (when indexing is not active) */}
        {!indexing.active && indexing.persisted === false && (
          <div className="p-4 rounded-2xl bg-rose-50/70 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-900/50">
            <div className="flex items-center justify-between mb-2">
              <span className="inline-flex items-center gap-2 text-xs font-semibold text-rose-900 dark:text-rose-300">
                <AlertCircle className="w-4 h-4" />
                <span>Index not saved to device storage</span>
              </span>
              {onRetryIndexing && (
                <button
                  type="button"
                  onClick={onRetryIndexing}
                  className="text-xs font-medium text-rose-700 dark:text-rose-400 hover:underline shrink-0"
                >
                  Retry saving
                </button>
              )}
            </div>
            <p className="text-xs text-rose-800 dark:text-rose-200 mt-1">
              The knowledge index was processed but could not be written to IndexedDB.
              It will be available this session but lost on restart. {indexing.errors.length}
              error(s) may apply.
            </p>
          </div>
        )}

        {!indexing.active && indexing.persisted === true && indexing.errors.length === 0 && (
          <div className="p-3 rounded-2xl bg-teal-50/70 dark:bg-teal-950/20 border border-teal-200 dark:border-teal-500/50">
            <span className="text-xs text-teal-700 dark:text-teal-300 flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-teal-600 dark:bg-teal-400"></span>
              Knowledge index saved to device storage
            </span>
          </div>
        )}

        {/* Import Warnings / Errors Disclosure */}
        {indexing.errors.length > 0 && (
          <div className="p-4 rounded-2xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/50">
            <button
              type="button"
              onClick={() => setShowErrors((v) => !v)}
              className="w-full flex items-center justify-between text-xs font-semibold text-amber-900 dark:text-amber-300"
            >
              <span className="inline-flex items-center gap-2">
                <AlertCircle className="w-4 h-4" />
                <span>
                  {indexing.errors.length} skipped or unreadable{' '}
                  {indexing.errors.length === 1 ? 'file' : 'files'}
                </span>
              </span>
              <span>{showErrors ? 'Hide details' : 'View details'}</span>
            </button>
            {showErrors && (
              <ul className="mt-3 space-y-1 text-xs text-amber-800 dark:text-amber-200/80 font-mono">
                {indexing.errors.slice(0, 20).map((err, i) => (
                  <li key={i} className="break-all">
                    {err}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Empty index guidance when errors prevented indexing */}
        {chunks.length === 0 && indexing.errors.length > 0 && !indexing.active && (
          <div className="p-4 rounded-2xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/50">
            <h3 className="text-sm font-bold text-amber-900 dark:text-amber-300">
              Knowledge index is empty
            </h3>
            <p className="text-xs text-amber-800 dark:text-amber-200 mt-1">
              No documents were successfully indexed. {indexing.errors.length} file(s) were skipped or
              could not be read. See the errors above for details. Try re-importing the folder or
              individual files.
            </p>
          </div>
        )}

        {/* Indexed Source Inventory */}
        {chunks.length > 0 && (
          <div className="p-5 rounded-2xl bg-white dark:bg-[#14171F] border border-slate-200/90 dark:border-slate-800 space-y-3">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">Indexed Source Inventory</h2>
            <div className="max-h-64 overflow-y-auto space-y-2">
              {[...new Map(chunks.map((c) => [c.source, chunks.filter((x) => x.source === c.source).length])).entries()]
                .sort(([a], [b]) => a.localeCompare(b)).map(([source, count]) => (
                  <div key={source} className="flex items-center justify-between gap-3 p-2 rounded-lg bg-slate-50 dark:bg-[#0D1016]">
                    <span className="text-xs font-mono text-slate-700 dark:text-slate-300 break-all">{source}</span>
                    <span className="text-xs text-teal-700 dark:text-teal-400 shrink-0">{count} chunks</span>
                  </div>
                ))}
            </div>
          </div>
        )}

        {/* Main 2-Column Layout */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
          {/* Live Search Tester (2 cols) */}
          <div className="lg:col-span-2 p-5 rounded-2xl bg-white dark:bg-[#14171F] border border-slate-200/90 dark:border-slate-800 space-y-4">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Search Local Index
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Test BM25 retrieval in English, Kannada (ಕನ್ನಡ), or Devanagari (देवनागरी). Zero
                document bytes ever leave this device.
              </p>
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search e.g. ಕನ್ನಡ, देवनागरी, architecture, playbook…"
                className="w-full pl-10 pr-4 min-h-[44px] rounded-xl bg-slate-50 dark:bg-[#0B0D11] border border-slate-200 dark:border-slate-800 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-600"
              />
            </div>

            {query.trim() ? (
              hits.length > 0 ? (
                <div className="space-y-3">
                  {hits.map((hit, i) => (
                    <div
                      key={hit.id}
                      className="p-4 rounded-xl bg-slate-50 dark:bg-[#0D1016] border border-slate-200/80 dark:border-slate-800/80"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-mono font-semibold text-teal-700 dark:text-teal-400 truncate">
                          [K{i + 1}] {hit.source}
                        </span>
                        <span className="font-mono text-slate-500 dark:text-slate-400 shrink-0 tabular-nums">
                          Score {hit.score}
                        </span>
                      </div>
                      <p className="mt-2 text-sm text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-wrap line-clamp-4">
                        {hit.text}
                      </p>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-slate-500 dark:text-slate-400 py-4">
                  No indexed chunks matched "{query}".
                </p>
              )
            ) : (
              <div className="py-6 text-center text-sm text-slate-500 dark:text-slate-400">
                <BookOpen className="w-6 h-6 mx-auto mb-2 opacity-50" />
                <p>Enter a keyword or Indic phrase above to preview exact chunks Kitta will cite.</p>
              </div>
            )}
          </div>

          {/* Right Rail: Supported Formats & Index Controls */}
          <div className="space-y-4">
            <div className="p-5 rounded-2xl bg-white dark:bg-[#14171F] border border-slate-200/90 dark:border-slate-800 space-y-3">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                LiteParse On-Device Engine
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                Extracts structured text from <strong>PDF, DOCX, XLSX, Markdown, HTML, CSV, JSON</strong>,
                and source code with full Unicode NFC normalization so Kannada (ಒತ್ತಕ್ಷರ) and
                Devanagari (संयुक्ताक्षर) stay intact.
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                Uses browser-provided File objects directly, preventing Android directory-handle{' '}
                <code className="font-mono">NotReadableError</code> failures and working natively on
                iOS Safari.
              </p>
            </div>

            {chunks.length > 0 && (
              <div className="p-5 rounded-2xl bg-white dark:bg-[#14171F] border border-slate-200/90 dark:border-slate-800 space-y-3">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">Index Storage</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Stored privately in on-device IndexedDB. Clearing removes cached chunks without
                  deleting your source files.
                </p>
                <button
                  type="button"
                  onClick={() => void onClearIndex()}
                  className="w-full min-h-[42px] rounded-xl border border-rose-200 dark:border-rose-900/60 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 inline-flex items-center justify-center gap-2"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Clear Knowledge Index</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
