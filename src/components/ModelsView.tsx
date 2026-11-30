import React, {useMemo, useState} from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  FolderOpen,
  HardDrive,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {
  LocalModelPackage,
  ModelCatalogItem,
  WorkspaceModelsDiscovery,
} from '../types';

interface ModelsViewProps {
  catalog: ModelCatalogItem[];
  localPackages: LocalModelPackage[];
  workspaceModelsDiscovery: WorkspaceModelsDiscovery;
  activeModelId: string | null;
  loadingModelId: string | null;
  loadProgress: number;
  loadStatusText: string;
  deviceLostNotice?: string;
  webGpuAvailable: boolean;
  webllmSource: string;
  workspaceConnected: boolean;
  onLoadModel: (modelId: string) => Promise<void>;
  onUnloadModel: () => Promise<void>;
  onClearModelCacheById: (modelId: string) => Promise<number>;
  onDismissDeviceLost?: () => void;
  onRefreshLocalModels: () => Promise<void>;
  onGoToFiles: () => void;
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
  workspaceModelsDiscovery,
  activeModelId,
  loadingModelId,
  loadProgress,
  loadStatusText,
  deviceLostNotice,
  webGpuAvailable,
  webllmSource,
  workspaceConnected,
  onLoadModel,
  onUnloadModel,
  onClearModelCacheById,
  onDismissDeviceLost,
  onRefreshLocalModels,
  onGoToFiles,
}) => {
  const [query, setQuery] = useState('');
  const [showFullCatalog, setShowFullCatalog] = useState(false);
  const [clearingModelId, setClearingModelId] = useState<string | null>(null);
  const [cacheNotice, setCacheNotice] = useState<string>('');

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

  const handleClearCacheForModel = async (modelId: string) => {
    setClearingModelId(modelId);
    setCacheNotice('');
    try {
      const removed = await onClearModelCacheById(modelId);
      setCacheNotice(
        removed > 0
          ? `Cleared ${removed} cached ${removed === 1 ? 'entry' : 'entries'} for ${modelId}.`
          : `No cached shards found for ${modelId}.`,
      );
    } catch (err) {
      setCacheNotice(
        `Could not clear cache for ${modelId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setClearingModelId(null);
    }
  };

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

        {/* WebGPU Device-Lost Recovery Banner */}
        {deviceLostNotice && (
          <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300/80 dark:border-amber-800 flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">WebGPU GPU context reset</div>
                <p className="mt-0.5">{deviceLostNotice}</p>
              </div>
            </div>
            {onDismissDeviceLost && (
              <button
                type="button"
                onClick={onDismissDeviceLost}
                aria-label="Dismiss GPU reset notice"
                className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/40 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        )}

        {/* Per-model cache feedback */}
        {cacheNotice && (
          <div className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300 flex items-center justify-between gap-2">
            <span>{cacheNotice}</span>
            <button
              type="button"
              onClick={() => setCacheNotice('')}
              aria-label="Dismiss cache notice"
              className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            >
              <X className="w-3.5 h-3.5" />
            </button>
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
                const isClearing = clearingModelId === model.id;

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

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={Boolean(loadingModelId) || isClearing}
                          onClick={() => void handleClearCacheForModel(model.id)}
                          title={`Clear cached weights for ${model.id}`}
                          className="min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1.5"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>{isClearing ? 'Clearing…' : 'Clear Cache'}</span>
                        </button>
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
              ) : workspaceModelsDiscovery.status === 'error' ? (
                <div className="mt-3 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 text-xs text-rose-700 dark:text-rose-300 leading-relaxed">
                  {workspaceModelsDiscovery.message ||
                    'Permission denied or unable to enumerate models/ in the connected workspace.'}
                </div>
              ) : workspaceModelsDiscovery.status === 'missing' ? (
                <p className="mt-3 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  Connected to workspace, but no <code className="font-mono">models/</code> folder
                  exists at the workspace root yet.
                </p>
              ) : localPackages.length === 0 ? (
                <p className="mt-3 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  <code className="font-mono">models/</code> folder found, but it contains no model
                  subfolders yet.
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
                        <div className="mt-1 text-slate-500 dark:text-slate-400">
                          Folder: {pkg.folderName}
                          {typeof pkg.fileCount === 'number' ? ` · ${pkg.fileCount} items` : ''}
                          {pkg.source ? ` · ${pkg.source}` : ''}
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
