import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  FileCode2,
  FolderOpen,
  Plus,
  Save,
  Search,
  Send,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import type {WorkspaceFile} from '../types';
import {extractTextFromFile} from '../lib/knowledge';
import {getKittaAndroidBridge} from '../lib/nativeBridge';
import {MarkdownMessage} from './MarkdownMessage';

interface FilesViewProps {
  files: WorkspaceFile[];
  workspaceMode: 'vault' | 'fs-handle';
  workspaceName: string;
  folderPickerSupported: boolean;
  workspaceNotice?: string;
  activeModelId: string | null;
  isGenerating: boolean;
  projectAnswer: string;
  onConnectFolder: () => Promise<void>;
  onImportFiles: (fileList: FileList) => Promise<void>;
  onCreateFile: (path: string, content: string) => Promise<void>;
  onSaveFile: (path: string, content: string) => Promise<void>;
  onDeleteFile: (path: string) => Promise<void>;
  onAskProject: (question: string, activeFile: WorkspaceFile | null) => Promise<void>;
  onStopGeneration: () => void;
}

export const FilesView: React.FC<FilesViewProps> = ({
  files,
  workspaceMode,
  workspaceName,
  folderPickerSupported,
  workspaceNotice,
  activeModelId,
  isGenerating,
  projectAnswer,
  onConnectFolder,
  onImportFiles,
  onCreateFile,
  onSaveFile,
  onDeleteFile,
  onAskProject,
  onStopGeneration,
}) => {
  const [selectedPath, setSelectedPath] = useState<string>(files[0]?.path || '');

// Fix React Hooks exhaustive-deps suppression
useEffect(() => {
  const timer = setTimeout(() => {
    setSelectedPath(files[0]?.path || '');
  }, 0);
  return () => clearTimeout(timer);
}, [files]);
  const [draftContent, setDraftContent] = useState<string>(files[0]?.content || '');
  const [dirty, setDirty] = useState(false);
  const [saveNotice, setSaveNotice] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [newFileName, setNewFileName] = useState('');
  const [creatingFile, setCreatingFile] = useState(false);
  const [question, setQuestion] = useState('');
  const [mobilePane, setMobilePane] = useState<'files' | 'editor' | 'ai'>('files');
  const [currentFolder, setCurrentFolder] = useState('');

  const importInputRef = useRef<HTMLInputElement | null>(null);
  // Guards against a slow lazy-read resolving after the user picked another file.
  const lazyRequestPathRef = useRef<string>('');

  /** Reads a lazily-scanned SAF file's content on demand via the native bridge. */
  const loadLazyContent = async (file: WorkspaceFile): Promise<string> => {
    const bridge = getKittaAndroidBridge();
    if (!file.lazy || !bridge?.readWorkspaceFile) return file.content;
    try {
      const raw = bridge.readWorkspaceFile(file.path);
      const payload = JSON.parse(raw) as {
        content?: string;
        encoding?: string;
        error?: string;
      };
      if (payload.error || typeof payload.content !== 'string') {
        return `[Could not read file: ${payload.error || 'unknown error'}]`;
      }
      if (payload.encoding === 'base64') {
        const bin = atob(payload.content);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const result = await extractTextFromFile(new File([bytes], file.name));
        return result.text;
      }
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.html') || lower.endsWith('.htm')) {
        const result = await extractTextFromFile(
          new File([payload.content], file.name, {type: 'text/html'}),
        );
        return result.text;
      }
      return payload.content;
    } catch (err) {
      return `[Could not read file: ${err instanceof Error ? err.message : String(err)}]`;
    }
  };

  const selectFileWithContent = (file: WorkspaceFile, markClean = true) => {
    setSelectedPath(file.path);
    setSaveNotice('');
    if (file.lazy) {
      lazyRequestPathRef.current = file.path;
      setDraftContent('Loading…');
      void loadLazyContent(file).then((text) => {
        if (lazyRequestPathRef.current === file.path) setDraftContent(text);
      });
    } else {
      setDraftContent(file.content);
    }
    if (markClean) setDirty(false);
    setMobilePane('editor');
  };

  const selectedFile = useMemo(
    () => files.find((f) => f.path === selectedPath) || null,
    [files, selectedPath],
  );

  // Keep the selection valid when the file list changes (async IndexedDB load,
  // folder connect, imports). Re-select the first file if the current path is
  // gone; refresh the draft only when the user isn't mid-edit.
  useEffect(() => {
    if (files.length === 0) {
      if (selectedPath) {
        setSelectedPath('');
        setDraftContent('');
        setDirty(false);
      }
      return;
    }
    if (!files.some((f) => f.path === selectedPath)) {
      selectFileWithContent(files[0]);
      return;
    }
    if (!dirty && selectedFile && draftContent !== selectedFile.content && !selectedFile.lazy) {
      setDraftContent(selectedFile.content);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files]);

  // Reset to the workspace root whenever a different folder is connected.
  useEffect(() => {
    setCurrentFolder('');
  }, [workspaceName]);

  const normalizedSearch = searchTerm.trim().toLowerCase();

  // Folder-first browsing: without a search term, show only the immediate
  // subfolders and direct files of currentFolder so nested SAF trees
  // (configs/, data/, models/) drill down instead of listing flat.
  const {childFolders, visibleFiles} = useMemo(() => {
    if (normalizedSearch) {
      return {
        childFolders: [] as {name: string; fullPath: string; fileCount: number}[],
        visibleFiles: files.filter(
          (f) =>
            f.path.toLowerCase().includes(normalizedSearch) ||
            f.content.toLowerCase().includes(normalizedSearch),
        ),
      };
    }

    const prefix = currentFolder ? `${currentFolder}/` : '';
    const folderCounts = new Map<string, number>();
    const direct: WorkspaceFile[] = [];

    for (const f of files) {
      if (prefix && !f.path.startsWith(prefix)) continue;
      const remainder = prefix ? f.path.slice(prefix.length) : f.path;
      const slashIdx = remainder.indexOf('/');
      if (slashIdx === -1) {
        direct.push(f);
      } else {
        const subName = remainder.slice(0, slashIdx);
        folderCounts.set(subName, (folderCounts.get(subName) || 0) + 1);
      }
    }

    const folders = [...folderCounts.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, fileCount]) => ({
        name,
        fullPath: prefix ? `${prefix}${name}` : name,
        fileCount,
      }));

    return {
      childFolders: folders,
      visibleFiles: direct.sort((a, b) => a.name.localeCompare(b.name)),
    };
  }, [files, currentFolder, normalizedSearch]);

  const handleSelectFile = (file: WorkspaceFile) => {
    selectFileWithContent(file);
    setSaveNotice('');
  };

  const handleSave = async () => {
    if (!selectedFile) return;
    await onSaveFile(selectedFile.path, draftContent);
    setDirty(false);
    setSaveNotice('Saved');
    setTimeout(() => setSaveNotice(''), 2000);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newFileName.trim().replace(/^\/+/, '');
    if (!clean) return;
    await onCreateFile(clean, `# ${clean}\n\n`);
    setNewFileName('');
    setCreatingFile(false);
    setSelectedPath(clean);
    setDraftContent(`# ${clean}\n\n`);
    setDirty(false);
    setMobilePane('editor');
  };

  const handleDelete = async (path: string) => {
    await onDeleteFile(path);
    if (selectedPath === path) {
      const next = files.find((f) => f.path !== path);
      setSelectedPath(next?.path || '');
      setDraftContent(next?.content || '');
      setDirty(false);
    }
  };

  const handleAsk = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isGenerating) {
      onStopGeneration();
      return;
    }
    const q = question.trim();
    if (!q) return;
    await onAskProject(q, selectedFile ? {...selectedFile, content: draftContent} : null);
  };

  return (
    <div className="h-full flex flex-col min-h-0">
      {/* Header Bar */}
      <div className="px-4 lg:px-6 py-3 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/80 dark:bg-[#11141B]/80 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="min-w-0">
          <h1 className="text-base font-bold text-slate-900 dark:text-white truncate">
            {workspaceName}
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {workspaceMode === 'fs-handle' ? 'Device Folder' : 'Device Vault (iOS & Android)'} ·{' '}
            {files.length} {files.length === 1 ? 'file' : 'files'}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <input
            ref={importInputRef}
            type="file"
            multiple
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
            onClick={() => importInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#14171F] text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Import files</span>
          </button>

          {folderPickerSupported && (
            <button
              type="button"
              onClick={() => void onConnectFolder()}
              className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] rounded-xl bg-teal-700 dark:bg-teal-600 text-white text-xs font-medium hover:opacity-90 whitespace-nowrap"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>Connect folder</span>
            </button>
          )}
        </div>
      </div>

      {workspaceNotice && (
        <div className="px-4 lg:px-6 py-2.5 bg-amber-50/90 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-900/50 text-xs text-amber-900 dark:text-amber-200 shrink-0">
          {workspaceNotice}
        </div>
      )}

      {/* Mobile Sub-Pane Switcher */}
      <div className="flex lg:hidden border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0D1016] px-3 py-1.5 gap-1 shrink-0">
        {(
          [
            ['files', 'Files'],
            ['editor', 'Editor'],
            ['ai', 'Project AI'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setMobilePane(id)}
            className={`flex-1 min-h-[38px] rounded-lg text-xs font-semibold transition-colors ${
              mobilePane === id
                ? 'bg-white dark:bg-[#181C26] text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Responsive 3-Column Desktop / Single-Pane Mobile Workspace */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12">
        {/* Column 1: File Explorer */}
        <div
          className={`${
            mobilePane === 'files' ? 'flex' : 'hidden'
          } lg:flex lg:col-span-3 flex-col min-h-0 border-r border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-[#11141B]`}
        >
          <div className="p-3 space-y-2 border-b border-slate-200/80 dark:border-slate-800/80">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Search files & text…"
                  className="w-full pl-8 pr-3 min-h-[38px] rounded-xl bg-slate-50 dark:bg-[#0B0D11] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-600"
                />
              </div>
              <button
                type="button"
                onClick={() => setCreatingFile((v) => !v)}
                aria-label="New file"
                className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>

            {creatingFile && (
              <form onSubmit={handleCreate} className="flex gap-1.5">
                <input
                  type="text"
                  value={newFileName}
                  onChange={(e) => setNewFileName(e.target.value)}
                  placeholder="notes/plan.md"
                  autoFocus
                  className="flex-1 px-2.5 min-h-[36px] rounded-lg bg-slate-50 dark:bg-[#0B0D11] border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white"
                />
                <button
                  type="submit"
                  className="px-3 min-h-[36px] rounded-lg bg-teal-700 text-white text-xs font-medium"
                >
                  Create
                </button>
              </form>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            {!normalizedSearch && currentFolder && (
              <div className="flex items-center justify-between rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70 px-3 py-2 text-xs text-slate-600 dark:text-slate-300">
                <span className="truncate font-mono text-teal-700 dark:text-emerald-400">
                  /{currentFolder}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const lastSlash = currentFolder.lastIndexOf('/');
                    setCurrentFolder(lastSlash === -1 ? '' : currentFolder.slice(0, lastSlash));
                  }}
                  className="ml-2 shrink-0 rounded-lg bg-slate-200 dark:bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-300 dark:hover:bg-slate-700"
                >
                  ← Up
                </button>
              </div>
            )}

            {childFolders.map((folder) => (
              <button
                key={folder.fullPath}
                type="button"
                onClick={() => setCurrentFolder(folder.fullPath)}
                className="flex w-full items-center justify-between rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 px-3.5 py-3 text-left transition hover:border-teal-500/40 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">
                    {folder.name}/
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    {folder.fileCount} {folder.fileCount === 1 ? 'item' : 'items'}
                  </div>
                </div>
                <span className="text-xs text-teal-600 dark:text-emerald-400 shrink-0">Open →</span>
              </button>
            ))}

            {visibleFiles.map((file) => {
              const isSelected = file.path === selectedPath;
              return (
                <div
                  key={file.path}
                  className={`flex items-center gap-2 rounded-xl px-3 py-2 transition-colors ${
                    isSelected
                      ? 'bg-teal-50 dark:bg-teal-950/50 text-teal-950 dark:text-teal-100'
                      : 'hover:bg-slate-100 dark:hover:bg-slate-800/60 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleSelectFile(file)}
                    className="flex-1 flex items-center gap-2.5 text-left min-w-0 min-h-[32px]"
                  >
                    <FileCode2 className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-medium truncate">{file.path}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {Math.max(1, Math.round(file.size / 1024))} KB
                      </div>
                    </div>
                  </button>
                  {file.origin === 'vault' && (
                    <button
                      type="button"
                      onClick={() => void handleDelete(file.path)}
                      aria-label={`Delete ${file.path}`}
                      className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-600"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              );
            })}

            {visibleFiles.length === 0 && childFolders.length === 0 && (
              <p className="p-4 text-xs text-slate-500 dark:text-slate-400 text-center">
                {normalizedSearch ? 'No matching files.' : 'This folder is empty.'}
              </p>
            )}
          </div>
        </div>

        {/* Column 2: File Editor */}
        <div
          className={`${
            mobilePane === 'editor' ? 'flex' : 'hidden'
          } lg:flex lg:col-span-5 flex-col min-h-0 border-r border-slate-200/80 dark:border-slate-800/80 bg-[#F7F8FA] dark:bg-[#0B0D11]`}
        >
          <div className="px-4 py-2.5 border-b border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-[#14171F] flex items-center justify-between gap-2 shrink-0">
            <span className="text-xs font-mono font-medium text-slate-700 dark:text-slate-200 truncate">
              {selectedFile ? selectedFile.path : 'No file selected'}
            </span>
            <div className="flex items-center gap-2 shrink-0">
              {saveNotice && (
                <span className="text-xs text-teal-700 dark:text-teal-400 font-medium">
                  {saveNotice}
                </span>
              )}
              <button
                type="button"
                disabled={!selectedFile || !dirty}
                onClick={() => void handleSave()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-lg bg-slate-900 dark:bg-teal-600 text-white text-xs font-medium disabled:opacity-40"
              >
                <Save className="w-3.5 h-3.5" />
                <span>Save</span>
              </button>
            </div>
          </div>

          {selectedFile ? (
            <textarea
              value={draftContent}
              onChange={(e) => {
                setDraftContent(e.target.value);
                setDirty(true);
              }}
              spellCheck={false}
              className="flex-1 w-full p-4 bg-transparent font-mono text-xs sm:text-[13px] leading-relaxed text-slate-800 dark:text-slate-200 resize-none focus:outline-none"
            />
          ) : (
            <div className="flex-1 flex items-center justify-center p-6 text-sm text-slate-500 dark:text-slate-400">
              Select or create a file to inspect and edit.
            </div>
          )}
        </div>

        {/* Column 3: Project AI */}
        <div
          className={`${
            mobilePane === 'ai' ? 'flex' : 'hidden'
          } lg:flex lg:col-span-4 flex-col min-h-0 bg-white dark:bg-[#14171F]`}
        >
          <div className="px-4 py-3 border-b border-slate-200/80 dark:border-slate-800/80 shrink-0">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">Project AI</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Grounded in {selectedFile ? selectedFile.name : 'your workspace'} and indexed knowledge.
            </p>
          </div>

          <div className="flex-1 overflow-y-auto p-4">
            {projectAnswer ? (
              <MarkdownMessage content={projectAnswer} />
            ) : (
              <div className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed space-y-2">
                <p>
                  Ask questions about the open file, request bug fixes, or summarize architecture
                  decisions across your local knowledge index.
                </p>
                {!activeModelId && (
                  <p className="text-amber-700 dark:text-amber-400">
                    Load a local WebGPU model in the Models tab for full AI code reasoning, or ask a
                    search query to inspect matching local excerpts immediately.
                  </p>
                )}
              </div>
            )}
          </div>

          <form
            onSubmit={handleAsk}
            className="p-3 border-t border-slate-200/80 dark:border-slate-800/80 flex items-center gap-2 shrink-0"
          >
            <input
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask about this file or project…"
              className="flex-1 px-3.5 min-h-[44px] rounded-xl bg-slate-50 dark:bg-[#0B0D11] border border-slate-200 dark:border-slate-800 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-600"
            />
            <button
              type="submit"
              disabled={!isGenerating && !question.trim()}
              aria-label={isGenerating ? 'Stop generation' : 'Ask Project AI'}
              className={`min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center text-white transition-colors shrink-0 ${
                isGenerating
                  ? 'bg-rose-600 hover:bg-rose-700'
                  : 'bg-teal-700 dark:bg-teal-600 hover:opacity-90 disabled:opacity-40'
              }`}
            >
              {isGenerating ? <Square className="w-4 h-4 fill-current" /> : <Send className="w-4 h-4" />}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
