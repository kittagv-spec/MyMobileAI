import React, {useMemo, useState} from 'react';
import {
  CheckCircle2,
  Cpu,
  FolderOpen,
  HardDrive,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import type {LocalModelPackage, ModelCatalogItem} from '../types';
import {getKittaAndroidBridge, isRunningInsideNativeApp} from '../lib/nativeBridge';
import {loadNativeModelFromWorkspace, requestNativeModelSelection} from '../lib/webllm';

interface ModelsViewProps {
  catalog: ModelCatalogItem[];
  localPackages: LocalModelPackage[];
  activeModelId: string | null;
  loadingModelId: string | null;
  loadProgress: number;
  loadStatusText: string;
  webGpuAvailable: boolean;
  webllmSource: string;
  workspaceConnected: boolean;
  /** Whether the connected workspace actually contains a models/ directory. */
  workspaceModelsDirPresent?: boolean;
  onLoadModel: (modelId: string) => Promise<void>;
  onUnloadModel: () => Promise<void>;
  onClearModelCache?: (modelId: string) => Promise<void>;
  onRefreshLocalModels: () => Promise<void>;
  onGoToFiles: () => void;
  workspaceRoot: FileSystemDirectoryHandle | null;
}

const TIER_LABELS: Record<ModelCatalogItem['tier'], string> = {
  capable: 'Highest Quality',
  balanced: 'Balanced Quality',
  'ultra-fast': 'Compact Mobile',
  catalog: 'Full Catalogue',
};

export const ModelsView: React.FC<ModelsViewProps> = ({
  catalog,
  localPackages,
  activeModelId,
  loadingModelId,
  loadProgress,
  loadStatusText,
  webGpuAvailable,
  webllmSource,
  workspaceConnected,
  workspaceModelsDirPresent,
  onLoadModel,
  onUnloadModel,
  onClearModelCache,
  onRefreshLocalModels,
  onGoToFiles,
  workspaceRoot,
}) => {
  const [query, setQuery] = useState('');
  const [showFullCatalog, setShowFullCatalog] = useState(false);
  const [downloadId, setDownloadId] = useState<string | null>(null);
  const [downloadStatus, setDownloadStatus] = useState('');
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [downloadCancel, setDownloadCancel] = useState<AbortController | null>(null);

  const downloadModel = async (model: ModelCatalogItem) => {
    if (!model.modelUrl) return;
    const controller = new AbortController();
    setDownloadCancel(controller);
    setDownloadId(model.id);
    setDownloadProgress(0);
    setDownloadStatus('Reading repository file list…');
    try {
      if (!workspaceRoot && isRunningInsideNativeApp()) {
        await downloadModelNative(model, controller);
        return;
      }
      if (!workspaceRoot) throw new Error('No workspace folder connected.');
      const modelsDir = await workspaceRoot.getDirectoryHandle('models', {create: true});
      const folderName = model.id.replace(/[^a-zA-Z0-9._-]+/g, '_');
      const outDir = await modelsDir.getDirectoryHandle(folderName, {create: true});
      const base = model.modelUrl.replace(/\/$/, '');
      const repoPath = new URL(base).pathname.replace(/^\//, '').replace(/\/$/, '');
      const api = `https://huggingface.co/api/models/${repoPath}/tree/main?recursive=true`;
      const listResponse = await fetch(api, {signal: controller.signal});
      if (!listResponse.ok) throw new Error(`Repository listing HTTP ${listResponse.status}`);
      const listing = await listResponse.json();
      const files = (Array.isArray(listing) ? listing : []).filter((f: any) => f.type === 'file' && f.path !== '.gitattributes');
      if (!files.length) throw new Error('No downloadable files found.');
      const totalBytes = files.reduce((sum: number, f: any) => sum + (Number(f.size) || 0), 0);
      let downloadedBytes = 0;
      for (const file of files) {
        if (controller.signal.aborted) throw new DOMException('Download cancelled', 'AbortError');
        setDownloadStatus(`Downloading ${file.path}`);
        const url = `${base}/resolve/main/${file.path.split('/').map(encodeURIComponent).join('/')}`;
        const response = await fetch(url, {signal: controller.signal});
        if (!response.ok) throw new Error(`Download HTTP ${response.status} for ${file.path}`);
        let target = outDir;
        const parts = file.path.split('/');
        for (let i = 0; i < parts.length - 1; i++) target = await target.getDirectoryHandle(parts[i], {create: true});
        const handle = await target.getFileHandle(parts[parts.length - 1], {create: true});
        const writer = await handle.createWritable();
        if (response.body) {
          const reader = response.body.getReader();
          while (true) {
            const {done, value} = await reader.read();
            if (done) break;
            await writer.write(value);
            downloadedBytes += value.byteLength;
            setDownloadProgress(totalBytes ? Math.min(1, downloadedBytes / totalBytes) : 0);
          }
        } else {
          const blob = await response.blob();
          await writer.write(blob);
          downloadedBytes += blob.size;
          setDownloadProgress(totalBytes ? Math.min(1, downloadedBytes / totalBytes) : 0);
        }
        await writer.close();
      }
      if (model.modelLib) {
        setDownloadStatus('Downloading model runtime library…');
        const r = await fetch(model.modelLib, {signal: controller.signal});
        if (!r.ok) throw new Error(`Runtime library HTTP ${r.status}`);
        const name = model.modelLib.split('/').pop() || 'model_lib.wasm';
        const h = await outDir.getFileHandle(name, {create: true});
        const w = await h.createWritable();
        await w.write(await r.blob());
        await w.close();
      }
      const metadata = {model_id: model.id, source: model.modelUrl, model_lib: model.modelLib || null, downloaded_at: new Date().toISOString(), files: files.map((f: any) => f.path)};
      const mh = await outDir.getFileHandle('kitta-model.json', {create: true});
      const mw = await mh.createWritable();
      await mw.write(JSON.stringify(metadata, null, 2));
      await mw.close();
      setDownloadStatus('Download complete');
      await onRefreshLocalModels();
    } catch (error) {
      setDownloadStatus(error instanceof Error ? error.message : 'Download failed');
    } finally {
      setDownloadId(null);
      setDownloadCancel(null);
    }
  };

  const downloadModelNative = async (
    model: ModelCatalogItem,
    controller: AbortController,
  ): Promise<void> => {
    const bridge = getKittaAndroidBridge();
    if (!bridge?.downloadFile) throw new Error('Native download bridge is not available.');
    const modelUrl = model.modelUrl;
    if (!modelUrl) throw new Error('Model has no download URL.');
    const base = modelUrl.replace(/\/$/, '');
    const repoPath = new URL(base).pathname.replace(/^\//, '').replace(/\/$/, '');
    const api = `https://huggingface.co/api/models/${repoPath}/tree/main?recursive=true`;
    const listResponse = await fetch(api, {signal: controller.signal});
    if (!listResponse.ok) throw new Error(`Repository listing HTTP ${listResponse.status}`);
    const listing = await listResponse.json();
    const files = (Array.isArray(listing) ? listing : []).filter(
      (f: any) => f.type === 'file' && f.path !== '.gitattributes',
    );
    if (!files.length) throw new Error('No downloadable files found.');
    const totalBytes = files.reduce((sum: number, f: any) => sum + (Number(f.size) || 0), 0);
    let downloadedBytes = 0;
    const folderName = model.id.replace(/[^a-zA-Z0-9._-]+/g, '_');

    for (const file of files) {
      if (controller.signal.aborted) throw new DOMException('Download cancelled', 'AbortError');
      setDownloadStatus(`Downloading ${file.path}`);
      const url = `${base}/resolve/main/${file.path.split('/').map(encodeURIComponent).join('/')}`;
      const relPath = `models/${folderName}/${file.path}`;
      const ok = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(bridge.downloadFile!(url, relPath)), 0);
        controller.signal.addEventListener('abort', () => {
          clearTimeout(timer);
          resolve(false);
        }, {once: true});
      });
      if (!ok) throw new Error(`Native download failed for ${file.path}`);
      downloadedBytes += Number(file.size) || 0;
      setDownloadProgress(totalBytes ? Math.min(1, downloadedBytes / totalBytes) : 0);
    }

    if (model.modelLib) {
      setDownloadStatus('Downloading model runtime library…');
      const modelLib = model.modelLib;
      const relPath = `models/${folderName}/${modelLib.split('/').pop() || 'model_lib.wasm'}`;
      const ok = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(bridge.downloadFile!(modelLib, relPath)), 0);
        controller.signal.addEventListener('abort', () => {
          clearTimeout(timer);
          resolve(false);
        }, {once: true});
      });
      if (!ok) throw new Error('Native download failed for model library');
    }

    const metadata = {
      model_id: model.id,
      source: model.modelUrl,
      model_lib: model.modelLib || null,
      downloaded_at: new Date().toISOString(),
      files: files.map((f: any) => f.path),
    };
    const metaOk = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() =>
        resolve(bridge.saveFile!(`models/${folderName}/kitta-model.json`, JSON.stringify(metadata, null, 2))),
      0);
      controller.signal.addEventListener('abort', () => {
        clearTimeout(timer);
        resolve(false);
      }, {once: true});
    });
    if (!metaOk) throw new Error('Failed to write model metadata');
    setDownloadStatus('Download complete');
    await onRefreshLocalModels();
  };

  const deleteDownloadedModel = async (modelId: string) => {
    if (!workspaceRoot || !confirm(`Delete downloaded files for ${modelId}?`)) return;
    try {
      const modelsDir = await workspaceRoot.getDirectoryHandle('models');
      const folderName = modelId.replace(/[^a-zA-Z0-9._-]+/g, '_');
      await modelsDir.removeEntry(folderName, {recursive: true});
      await onRefreshLocalModels();
    } catch (error) {
      setDownloadStatus(error instanceof Error ? error.message : 'Delete failed');
    }
  };

  const visibleModels = useMemo(() => {
    const q = query.trim().toLowerCase();
    return catalog.filter((m) => {
      if (!showFullCatalog && m.tier === 'catalog') return false;
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        m.family.toLowerCase().includes(q) ||
        m.description.toLowerCase().includes(q)
      );
    });
  }, [catalog, query, showFullCatalog]);

  return (
    <div className="h-full overflow-y-auto px-4 lg:px-8 py-6">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Top Summary Header */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              On-Device AI Models
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              WebGPU: {webGpuAvailable ? 'Supported' : 'Not detected'} · Runtime: {webllmSource}
            </p>
          </div>

          {activeModelId && (
            <button
              type="button"
              onClick={() => void onUnloadModel()}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#14171F] text-sm font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors whitespace-nowrap shrink-0"
            >
              <Trash2 className="w-4 h-4" />
              <span>Unload Active Model</span>
            </button>
          )}
        </div>

        {isRunningInsideNativeApp() && (
          <div className="p-4 rounded-2xl border border-teal-600/40 dark:border-teal-500/40 bg-teal-50 dark:bg-teal-950/20">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="font-semibold text-slate-900 dark:text-white">Native GGUF model</h2>
                <p className="text-xs mt-1 text-slate-600 dark:text-slate-400">Select a GGUF file from Android storage for llama.cpp inference.</p>
              </div>
              <button type="button" onClick={() => requestNativeModelSelection()}
                className="px-4 py-2.5 min-h-[44px] rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-sm font-semibold">
                Select GGUF file
              </button>
            </div>
          </div>
        )}

        {/* Active Loading Progress */}
        {loadingModelId && (
          <div className="p-5 rounded-2xl bg-white dark:bg-[#14171F] border border-teal-600/40 dark:border-teal-500/40">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <Loader2 className="w-4 h-4 animate-spin text-teal-600 dark:text-teal-400 shrink-0" />
                <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                  Loading {loadingModelId}
                </span>
              </div>
              <span className="font-mono text-xs font-semibold text-teal-700 dark:text-teal-400 tabular-nums shrink-0">
                {Math.round(loadProgress * 100)}%
              </span>
            </div>
            <div className="mt-3 h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-teal-600 dark:bg-teal-500 transition-all duration-200"
                style={{width: `${Math.max(3, Math.round(loadProgress * 100))}%`}}
              />
            </div>
            <p className="mt-2.5 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              {loadStatusText}
            </p>
          </div>
        )}

        {downloadId && (
          <div className="p-4 rounded-2xl border border-teal-600/40 bg-teal-50 dark:bg-teal-950/20">
            <div className="flex justify-between items-center gap-3 text-sm"><span className="font-semibold truncate">{downloadId}</span><span className="font-mono">{Math.round(downloadProgress * 100)}%</span></div>
            <div className="mt-2 h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden"><div className="h-full bg-teal-600 transition-all" style={{width: `${downloadProgress * 100}%`}} /></div>
            <p className="mt-2 text-xs">{downloadStatus}</p>
            <button type="button" onClick={() => downloadCancel?.abort()} className="mt-3 px-3 py-2 rounded-lg border text-xs font-semibold">Cancel download</button>
          </div>
        )}
        {/* Two-column Desktop / Stacked Mobile Layout */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
          {/* Primary Model Catalogue (2 cols on desktop) */}
          <div className="lg:col-span-2 space-y-4">
            <div className="flex flex-col sm:flex-row gap-3 sm:items-center justify-between">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter models by name or family…"
                  className="w-full pl-10 pr-4 min-h-[44px] rounded-xl bg-white dark:bg-[#14171F] border border-slate-200 dark:border-slate-800 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-teal-600"
                />
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300 cursor-pointer min-h-[44px] px-1 shrink-0">
                <input
                  type="checkbox"
                  checked={showFullCatalog}
                  onChange={(e) => setShowFullCatalog(e.target.checked)}
                  className="w-4 h-4 rounded accent-teal-600"
                />
                <span>Show full WebLLM list</span>
              </label>
            </div>

            <div className="space-y-3">
              {visibleModels.map((model) => {
                const isActive = activeModelId === model.id;
                const isLoading = loadingModelId === model.id;

                return (
                  <div
                    key={model.id}
                    className={`p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#14171F] border transition-colors ${
                      isActive
                        ? 'border-teal-600 dark:border-teal-500'
                        : 'border-slate-200/90 dark:border-slate-800'
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h3 className="text-base font-bold text-slate-900 dark:text-white truncate">
                            {model.name}
                          </h3>
                          {isActive && (
                            <CheckCircle2 className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                          )}
                        </div>
                        <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                          <span>{TIER_LABELS[model.tier]}</span>
                          {model.vramMB && (
                            <>
                              <span aria-hidden="true"> · </span>
                              <span className="font-mono">{model.vramMB} MB GPU VRAM</span>
                            </>
                          )}
                          <span aria-hidden="true"> · </span>
                          <span>{model.family}</span>
                        </div>
                        <p className="mt-2 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                          {model.description}
                        </p>
                      </div>

                      <div className="flex flex-col gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={Boolean(loadingModelId) || isActive || !webGpuAvailable}
                          onClick={() => void onLoadModel(model.id)}
                          className={`min-h-[44px] px-4 py-2 rounded-xl text-sm font-medium transition-colors whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-2 ${
                            isActive
                              ? 'bg-teal-50 dark:bg-teal-950/50 text-teal-800 dark:text-teal-300 cursor-default'
                              : 'bg-slate-900 dark:bg-teal-600 text-white hover:opacity-90 disabled:opacity-40'
                          }`}
                        >
                          {isLoading ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin" />
                              <span>Loading…</span>
                            </>
                          ) : isActive ? (
                            <span>Active</span>
                          ) : (
                            <>
                              <Cpu className="w-4 h-4" />
                              <span>Load model</span>
                            </>
                          )}
                        </button>
                        {workspaceConnected && model.modelUrl && (
                          localPackages.some((p) => p.modelId === model.id) ? (
                            <button type="button" onClick={() => void deleteDownloadedModel(model.id)} disabled={Boolean(loadingModelId) || Boolean(downloadId)} className="min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30">Delete downloaded files</button>
                          ) : (
                            <button type="button" onClick={() => void downloadModel(model)} disabled={Boolean(loadingModelId) || Boolean(downloadId)} className="min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium bg-teal-700 dark:bg-teal-600 text-white disabled:opacity-40">{downloadId === model.id ? 'Downloading…' : 'Download'}</button>
                          )
                        )}
                        {onClearModelCache && (
                          <button
                            type="button"
                            disabled={Boolean(loadingModelId)}
                            onClick={() => void onClearModelCache(model.id)}
                            title="Delete cached model weights for this model"
                            className="min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors whitespace-nowrap inline-flex items-center justify-center gap-1.5 disabled:opacity-40"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Clear cache</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}

              {visibleModels.length === 0 && (
                <div className="p-8 text-center rounded-2xl bg-white dark:bg-[#14171F] border border-slate-200 dark:border-slate-800 text-sm text-slate-500 dark:text-slate-400">
                  No models matched "{query}".
                </div>
              )}
            </div>
          </div>

          {/* Right Rail: Local Workspace Packages & Device Notes */}
          <div className="space-y-4">
            <div className="p-5 rounded-2xl bg-white dark:bg-[#14171F] border border-slate-200/90 dark:border-slate-800">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                  <span>Workspace models/</span>
                </h2>
                {workspaceConnected && (
                  <button
                    type="button"
                    onClick={() => void onRefreshLocalModels()}
                    aria-label="Refresh local models"
                    className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <RefreshCw className="w-4 h-4" />
                  </button>
                )}
              </div>

              {!workspaceConnected ? (
                <div className="mt-3 space-y-3">
                  <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                    Models loaded above are automatically cached in browser storage for offline reuse on
                    both Android and iOS. On Android/Desktop Chromium, you can also connect a physical
                    Kitta workspace folder to scan local <code className="font-mono">models/</code>{' '}
                    packages.
                  </p>
                  <button
                    type="button"
                    onClick={onGoToFiles}
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-2"
                  >
                    <FolderOpen className="w-4 h-4" />
                    <span>Manage Workspace in Files</span>
                  </button>
                </div>
              ) : localPackages.length === 0 ? (
                <p className="mt-3 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  {workspaceModelsDirPresent === false
                    ? 'The connected workspace has no models/ directory. Create one and place model packages inside models/<name>/.'
                    : workspaceModelsDirPresent === true
                      ? 'A models/ directory exists but no valid model subfolders were found inside it.'
                      : 'Connected to workspace, but no subfolders were found in models/ yet.'}
                </p>
              ) : (
                <div className="mt-3 space-y-2.5">
                  {localPackages.map((pkg) => (
                    <div
                      key={pkg.folderName}
                      className="p-3 rounded-xl bg-slate-50 dark:bg-[#0D1016] border border-slate-200/80 dark:border-slate-800 text-xs"
                    >
                      <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {pkg.modelId || pkg.folderName}
                      </div>
                      {pkg.error ? (
                        <div className="mt-1 text-rose-600 dark:text-rose-400">{pkg.error}</div>
                      ) : (
                        <div className="mt-1 space-y-2">
                          <div className="text-slate-500 dark:text-slate-400">
                            Folder: {pkg.folderName}{pkg.fileCount ? ` ? ${pkg.fileCount} files` : ''}
                          </div>
                          {pkg.source?.toLowerCase().endsWith('.gguf') && (
                            <button
                              type="button"
                              disabled={Boolean(loadingModelId)}
                              onClick={() => loadNativeModelFromWorkspace(pkg.source!)}
                              className="w-full min-h-[34px] rounded-lg bg-teal-700 dark:bg-teal-600 text-white text-xs font-medium hover:opacity-90 disabled:opacity-40"
                            >
                              Load GGUF Model
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="p-5 rounded-2xl bg-white dark:bg-[#14171F] border border-slate-200/90 dark:border-slate-800 space-y-2">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                Quality-First Tip
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                For the highest answer quality on flagship phones and desktop GPUs, choose{' '}
                <strong className="text-slate-900 dark:text-slate-200">Qwen 2.5 3B</strong> or{' '}
                <strong className="text-slate-900 dark:text-slate-200">Llama 3.2 3B</strong> and keep{' '}
                <strong className="text-slate-900 dark:text-slate-200">Deep Quality</strong> enabled
                in Chat. Run the Sanity Test in Setup after first load to verify clean output.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
