import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  ArrowLeft,
  ChevronRight,
  FileCode2,
  Folder,
  FolderOpen,
  Loader2,
  Plus,
  Save,
  Search,
  Send,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import type {WorkspaceFile, WorkspaceSubfolder} from '../types';
import {MarkdownMessage} from './MarkdownMessage';

interface FilesViewProps {
  files: WorkspaceFile[];
  subfolders?: WorkspaceSubfolder[];
  canNavigateUp?: boolean;
  workspaceMode: 'vault' | 'fs-handle';
  workspaceName: string;
  folderPickerSupported: boolean;
  workspaceNotice?: string;
  isConnectingFolder?: boolean;
  activeModelId: string | null;
  isGenerating: boolean;
  projectAnswer: string;
  onConnectFolder: () => Promise<void>;
  onOpenSubfolder?: (sub: WorkspaceSubfolder) => Promise<void>;
  onNavigateUp?: () => Promise<void>;
  onDisconnectFolder?: () => Promise<void>;
  onImportFiles: (fileList: FileList) => Promise<void>;
  onReadFile?: (path: string) => Promise<string>;
  onCreateFile: (path: string, content: string) => Promise<void>;
  onSaveFile: (path: string, content: string) => Promise<void>;
  onDeleteFile: (path: string) => Promise<void>;
  onAskProject: (question: string, activeFile: WorkspaceFile | null) => Promise<void>;
  onStopGeneration: () => void;
}

export const FilesView: React.FC<FilesViewProps> = ({
  files,
  subfolders = [],
  canNavigateUp = false,
  workspaceMode,
  workspaceName,
  folderPickerSupported,
  workspaceNotice,
  isConnectingFolder = false,
  activeModelId,
  isGenerating,
  projectAnswer,
  onConnectFolder,
  onOpenSubfolder,
  onNavigateUp,
  onDisconnectFolder,
  onImportFiles,
  onReadFile,
  onCreateFile,
  onSaveFile,
  onDeleteFile,
  onAskProject,
  onStopGeneration,
}) => {
  const [selectedPath, setSelectedPath] = useState<string>(files[0]?.path || '');
  const [draftContent, setDraftContent] = useState<string>(files[0]?.content || '');
  const [loadingFilePath, setLoadingFilePath] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saveNotice, setSaveNotice] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [newFileName, setNewFileName] = useState('');
  const [creatingFile, setCreatingFile] = useState(false);
  const [question, setQuestion] = useState('');
  const [mobilePane, setMobilePane] = useState<'files' | 'editor' | 'ai'>('files');

  const importInputRef = useRef<HTMLInputElement | null>(null);

  const selectedFile = useMemo(
    () => files.find((f) => f.path === selectedPath) || null,
    [files, selectedPath],
  );

  // Reset search filter when switching workspaces/folders
  useEffect(() => {
    setSearchTerm('');
    setSaveNotice('');
    setDirty(false);
  }, [workspaceName, workspaceMode]);

  // Keep selected file synced whenever folder contents change or finish lazy-loading
  useEffect(() => {
    if (files.length === 0) {
      if (selectedPath !== '') {
        setSelectedPath('');
        setDraftContent('');
        setDirty(false);
      }
      return;
    }

    const match = files.find((f) => f.path === selectedPath);
    if (!match) {
      const first = files[0];
      setSelectedPath(first.path);
      setDraftContent(first.content);
      setDirty(false);
      return;
    }

    if (!dirty && !match.needsRead && match.content !== draftContent) {
      setDraftContent(match.content);
    }
  }, [files, selectedPath, dirty, draftContent]);

  const filteredFiles = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return files;
    return files.filter(
      (f) => f.path.toLowerCase().includes(q) || f.content.toLowerCase().includes(q),
    );
  }, [files, searchTerm]);

  const filteredSubfolders = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return subfolders;
    return subfolders.filter((s) => s.name.toLowerCase().includes(q));
  }, [subfolders, searchTerm]);

  const handleSelectFile = async (file: WorkspaceFile) => {
    setSelectedPath(file.path);
    setDraftContent(file.content);
    setDirty(false);
    setSaveNotice('');
    setMobilePane('editor');

    if (file.needsRead && onReadFile) {
      setLoadingFilePath(file.path);
      try {
        const loaded = await onReadFile(file.path);
        setDraftContent(loaded);
      } finally {
        setLoadingFilePath((cur) => (cur === file.path ? null : cur));
      }
    }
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
          <div className="flex items-center gap-2 min-w-0">
            {workspaceMode === 'fs-handle' && canNavigateUp && onNavigateUp && (
              <button
                type="button"
                onClick={() => void onNavigateUp()}
                aria-label="Up to parent folder"
                className="inline-flex items-center gap-1 px-2 py-1 min-h-[30px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#14171F] text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Up</span>
              </button>
            )}
            <h1 className="text-base font-bold text-slate-900 dark:text-white truncate">
              {workspaceName}
            </h1>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
            {workspaceMode === 'fs-handle' ? 'Device Folder' : 'Device Vault (iOS & Android)'} ·{' '}
            {files.length} {files.length === 1 ? 'file' : 'files'}
            {subfolders.length > 0
              ? ` · ${subfolders.length} ${subfolders.length === 1 ? 'folder' : 'folders'}`
              : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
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
              disabled={isConnectingFolder}
              onClick={() => void onConnectFolder()}
              className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] rounded-xl bg-teal-700 dark:bg-teal-600 text-white text-xs font-medium hover:opacity-90 disabled:opacity-60 whitespace-nowrap"
            >
              {isConnectingFolder ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FolderOpen className="w-3.5 h-3.5" />
              )}
              <span>{isConnectingFolder ? 'Connecting…' : 'Connect folder'}</span>
            </button>
          )}

          {workspaceMode === 'fs-handle' && onDisconnectFolder && (
            <button
              type="button"
              onClick={() => void onDisconnectFolder()}
              className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#14171F] text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <span>Vault</span>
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
            {filteredSubfolders.length > 0 && onOpenSubfolder && (
              <div className="mb-2 space-y-1">
                <div className="px-2 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Subfolders ({filteredSubfolders.length})
                </div>
                {filteredSubfolders.map((sub) => (
                  <button
                    key={sub.docId}
                    type="button"
                    disabled={isConnectingFolder}
                    onClick={() => void onOpenSubfolder(sub)}
                    className="w-full flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/60 transition-colors min-h-[40px]"
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Folder className="w-4 h-4 text-amber-500 shrink-0" />
                      <span className="text-xs font-medium truncate">{sub.name}</span>
                    </span>
                    <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  </button>
                ))}
              </div>
            )}

            {filteredSubfolders.length > 0 && filteredFiles.length > 0 && (
              <div className="px-2 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Files ({filteredFiles.length})
              </div>
            )}

            {filteredFiles.map((file) => {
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
                    onClick={() => void handleSelectFile(file)}
                    className="flex-1 flex items-center gap-2.5 text-left min-w-0 min-h-[32px]"
                  >
                    <FileCode2 className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-medium truncate">{file.path}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {Math.max(1, Math.round(file.size / 1024))} KB
                        {file.readOnly ? ' · preview only' : ''}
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

            {filteredFiles.length === 0 && filteredSubfolders.length === 0 && (
              <p className="p-4 text-xs text-slate-500 dark:text-slate-400 text-center">
                {files.length === 0 && subfolders.length === 0
                  ? 'No direct files in this folder.'
                  : 'No matching files or folders.'}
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
                disabled={!selectedFile || !dirty || selectedFile.readOnly}
                onClick={() => void handleSave()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-lg bg-slate-900 dark:bg-teal-600 text-white text-xs font-medium disabled:opacity-40"
              >
                <Save className="w-3.5 h-3.5" />
                <span>Save</span>
              </button>
            </div>
          </div>

          {selectedFile ? (
            loadingFilePath === selectedFile.path ? (
              <div className="flex-1 flex items-center justify-center gap-2 p-6 text-xs text-slate-500 dark:text-slate-400">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Reading {selectedFile.name}…</span>
              </div>
            ) : (
              <textarea
                value={draftContent}
                readOnly={Boolean(selectedFile.readOnly)}
                onChange={(e) => {
                  if (selectedFile.readOnly) return;
                  setDraftContent(e.target.value);
                  setDirty(true);
                }}
                spellCheck={false}
                className="flex-1 w-full p-4 bg-transparent font-mono text-xs sm:text-[13px] leading-relaxed text-slate-800 dark:text-slate-200 resize-none focus:outline-none"
              />
            )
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
