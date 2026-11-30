import React, {useState} from 'react';
import {
  CheckCircle2,
  FlaskConical,
  HardDrive,
  Loader2,
  Moon,
  RefreshCw,
  Save,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';
import {safeStorageGet, safeStorageSet, sanitizeGenSettings} from '../lib/storage';
import type {
  GenerationSettings,
  RuntimeDiagnostics,
  SearchBackendId,
  WebSearchProviderId,
  WebSearchSettings,
} from '../types';
import {PWAInstallButton} from './PWAInstallButton';

interface SetupViewProps {
  theme: 'light' | 'dark';
  webEnabled: boolean;
  onToggleWeb: () => void;
  onToggleTheme: () => void;
  systemPrompt: string;
  onSaveSystemPrompt: (value: string) => void;
  memoryNotes: string;
  onSaveMemoryNotes: (value: string) => void;
  genSettings: GenerationSettings;
  onSaveGenSettings: (settings: GenerationSettings) => void;
  webSettings: WebSearchSettings;
  onSaveWebSettings: (settings: WebSearchSettings) => void;
  diagnostics: RuntimeDiagnostics | null;
  onRefreshDiagnostics: () => Promise<void>;
  onRunSanityTest: () => Promise<{passed: boolean; details: string[]}>;
  onClearModelCache: () => Promise<number>;
  activeModelId: string | null;
  appIconUrl: string;
}

const SEARCH_PROVIDER_ROWS: Array<{
  id: SearchBackendId;
  label: string;
  hint: string;
  needsKey: boolean;
  needsEndpoint: boolean;
}> = [
  {id: 'tavily', label: 'Tavily', hint: 'tvly-… API key', needsKey: true, needsEndpoint: false},
  {id: 'serper', label: 'Serper (Google)', hint: 'Serper.dev API key', needsKey: true, needsEndpoint: false},
  {id: 'brave', label: 'Brave Search', hint: 'Brave Search API key', needsKey: true, needsEndpoint: false},
  {id: 'searxng', label: 'SearXNG (self-hosted)', hint: 'https://searx.example.org', needsKey: false, needsEndpoint: true},
  {id: 'public-web', label: 'Public Web', hint: 'Wikipedia + DuckDuckGo — no key needed', needsKey: false, needsEndpoint: false},
];

const PROVIDER_STATUS = {
  configured: 'Configured',
  needsKey: 'API key required',
  needsEndpoint: 'Endpoint required',
  always: 'Always available',
  disabled: 'Disabled',
} as const;

export const SetupView: React.FC<SetupViewProps> = ({
  theme,
  webEnabled,
  onToggleWeb,
  onToggleTheme,
  systemPrompt,
  onSaveSystemPrompt,
  memoryNotes,
  onSaveMemoryNotes,
  genSettings,
  onSaveGenSettings,
  webSettings,
  onSaveWebSettings,
  diagnostics,
  onRefreshDiagnostics,
  onRunSanityTest,
  onClearModelCache,
  activeModelId,
  appIconUrl,
}) => {
  const {isNativeApp, isInstalled} = usePWAInstall();
  const [promptDraft, setPromptDraft] = useState(systemPrompt);
  const [memoryDraft, setMemoryDraft] = useState(memoryNotes);
  const [genDraft, setGenDraft] = useState<GenerationSettings>(genSettings);
  const [webDraft, setWebDraft] = useState<WebSearchSettings>(webSettings);
  const [savedBanner, setSavedBanner] = useState('');
  const [testing, setTesting] = useState(false);
  const [sanityResult, setSanityResult] = useState<{passed: boolean; details: string[]} | null>(null);
  const [cacheNotice, setCacheNotice] = useState('');
  const [offlineVerified, setOfflineVerified] = useState(
    () => safeStorageGet('kitta_offline_verified') === '1',
  );
  const [iconError, setIconError] = useState(false);

  const flashSaved = (label: string) => {
    setSavedBanner(label);
    setTimeout(() => setSavedBanner(''), 2200);
  };

  const handleRunTest = async () => {
    setTesting(true);
    setSanityResult(null);
    try {
      const result = await onRunSanityTest();
      setSanityResult(result);
    } catch (err) {
      setSanityResult({
        passed: false,
        details: [
          `Sanity test failed: ${err instanceof Error ? err.message : String(err)}`,
        ],
      });
    } finally {
      setTesting(false);
    }
  };

  const updateProvider = (
    id: SearchBackendId,
    patch: Partial<{enabled: boolean; apiKey: string; endpoint: string}>,
  ) => {
    setWebDraft((prev) => ({
      ...prev,
      providers: {
        ...prev.providers,
        [id]: {...prev.providers[id], ...patch},
      },
    }));
  };

  const providerStatus = (id: SearchBackendId): string => {
    const cfg = webDraft.providers[id];
    if (!cfg.enabled) return PROVIDER_STATUS.disabled;
    if (id === 'public-web') return PROVIDER_STATUS.always;
    if (id === 'searxng') {
      return cfg.endpoint.trim() ? PROVIDER_STATUS.configured : PROVIDER_STATUS.needsEndpoint;
    }
    return cfg.apiKey.trim() ? PROVIDER_STATUS.configured : PROVIDER_STATUS.needsKey;
  };

  const handleClearCache = async () => {
    const count = await onClearModelCache();
    setCacheNotice(
      count > 0
        ? `Cleared ${count} staged WebLLM cache ${count === 1 ? 'bucket' : 'buckets'}.`
        : 'No staged WebLLM cache buckets found.',
    );
    await onRefreshDiagnostics();
  };

  const handleMarkOffline = () => {
    const next = !offlineVerified;
    setOfflineVerified(next);
    safeStorageSet('kitta_offline_verified', next ? '1' : '0');
  };

  return (
    <div className="h-full overflow-y-auto px-4 lg:px-8 py-6">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            {!iconError ? (
              <img
                src={appIconUrl}
                alt="Kitta Mobile AI app icon"
                referrerPolicy="no-referrer"
                onError={() => setIconError(true)}
                className="w-12 h-12 rounded-2xl object-cover shadow-sm border border-slate-200 dark:border-slate-800 shrink-0"
              />
            ) : (
              <div className="w-12 h-12 rounded-2xl bg-teal-700 text-white font-display font-bold text-lg flex items-center justify-center shrink-0">
                K
              </div>
            )}
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                Agent Setup &amp; Diagnostics
              </h1>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                Quality-first parameters, multilingual identity, and Android / iOS diagnostics.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {savedBanner && (
              <span className="text-xs font-medium text-teal-700 dark:text-teal-400">
                {savedBanner}
              </span>
            )}
            <button
              type="button"
              onClick={onToggleTheme}
              className="inline-flex items-center gap-2 px-4 py-2.5 min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#14171F] text-sm font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              <span>{theme === 'dark' ? 'Light theme' : 'Dark theme'}</span>
            </button>
          </div>
        </div>

        {/* Two-Column Settings Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
          {/* Left Column: Agent Prompt, Memory & Generation */}
          <div className="space-y-6">
            <section className="p-5 rounded-2xl bg-white dark:bg-[#14171F] border border-slate-200/90 dark:border-slate-800 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-bold text-slate-900 dark:text-white">System Prompt</h2>
                <button
                  type="button"
                  onClick={() => {
                    onSaveSystemPrompt(promptDraft);
                    flashSaved('System prompt saved');
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-lg bg-slate-900 dark:bg-teal-600 text-white text-xs font-medium"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Save</span>
                </button>
              </div>
              <textarea
                rows={5}
                value={promptDraft}
                onChange={(e) => setPromptDraft(e.target.value)}
                className="w-full p-3.5 rounded-xl bg-slate-50 dark:bg-[#0B0D11] border border-slate-200 dark:border-slate-800 text-xs sm:text-sm leading-relaxed text-slate-800 dark:text-slate-200 focus:outline-none focus:border-teal-600"
              />
            </section>

            <section className="p-5 rounded-2xl bg-white dark:bg-[#14171F] border border-slate-200/90 dark:border-slate-800 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    Persistent Memory
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Added locally to context. Never place passwords or secrets here.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onSaveMemoryNotes(memoryDraft);
                    flashSaved('Memory saved');
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-lg bg-slate-900 dark:bg-teal-600 text-white text-xs font-medium shrink-0"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Save</span>
                </button>
              </div>
              <textarea
                rows={4}
                value={memoryDraft}
                onChange={(e) => setMemoryDraft(e.target.value)}
                placeholder="Preferred languages (e.g., respond in Kannada or English), coding style, or role context…"
                className="w-full p-3.5 rounded-xl bg-slate-50 dark:bg-[#0B0D11] border border-slate-200 dark:border-slate-800 text-xs sm:text-sm leading-relaxed text-slate-800 dark:text-slate-200 focus:outline-none focus:border-teal-600"
              />
            </section>

            <section className="p-5 rounded-2xl bg-white dark:bg-[#14171F] border border-slate-200/90 dark:border-slate-800 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    Quality &amp; Generation Tuning
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Low temperature and generous token budget favor thoughtful, complete replies.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    // Clamp draft values into the valid ranges before they can
                    // reach the WebLLM engine (empty/0/99 inputs are unsafe).
                    onSaveGenSettings(sanitizeGenSettings(genDraft));
                    flashSaved('Generation settings saved');
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-lg bg-slate-900 dark:bg-teal-600 text-white text-xs font-medium shrink-0"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Save</span>
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <label className="block text-xs text-slate-600 dark:text-slate-400">
                  Temperature
                  <input
                    type="number"
                    step="0.05"
                    min="0"
                    max="2"
                    value={genDraft.temperature}
                    onChange={(e) =>
                      setGenDraft({...genDraft, temperature: Number(e.target.value)})
                    }
                    className="mt-1 w-full px-3 min-h-[40px] rounded-xl bg-slate-50 dark:bg-[#0B0D11] border border-slate-200 dark:border-slate-800 font-mono text-sm text-slate-900 dark:text-white"
                  />
                </label>

                <label className="block text-xs text-slate-600 dark:text-slate-400">
                  Top P
                  <input
                    type="number"
                    step="0.05"
                    min="0.1"
                    max="1"
                    value={genDraft.topP}
                    onChange={(e) => setGenDraft({...genDraft, topP: Number(e.target.value)})}
                    className="mt-1 w-full px-3 min-h-[40px] rounded-xl bg-slate-50 dark:bg-[#0B0D11] border border-slate-200 dark:border-slate-800 font-mono text-sm text-slate-900 dark:text-white"
                  />
                </label>

                <label className="block text-xs text-slate-600 dark:text-slate-400">
                  Max tokens
                  <input
                    type="number"
                    step="64"
                    min="64"
                    max="4096"
                    value={genDraft.maxTokens}
                    onChange={(e) =>
                      setGenDraft({...genDraft, maxTokens: Number(e.target.value)})
                    }
                    className="mt-1 w-full px-3 min-h-[40px] rounded-xl bg-slate-50 dark:bg-[#0B0D11] border border-slate-200 dark:border-slate-800 font-mono text-sm text-slate-900 dark:text-white"
                  />
                </label>

                <label className="block text-xs text-slate-600 dark:text-slate-400">
                  Repetition penalty
                  <input
                    type="number"
                    step="0.05"
                    min="0.8"
                    max="2"
                    value={genDraft.repetitionPenalty}
                    onChange={(e) =>
                      setGenDraft({...genDraft, repetitionPenalty: Number(e.target.value)})
                    }
                    className="mt-1 w-full px-3 min-h-[40px] rounded-xl bg-slate-50 dark:bg-[#0B0D11] border border-slate-200 dark:border-slate-800 font-mono text-sm text-slate-900 dark:text-white"
                  />
                </label>

                <label className="block text-xs text-slate-600 dark:text-slate-400 col-span-2 sm:col-span-2">
                  Context window (applies on next model load)
                  <input
                    type="number"
                    step="512"
                    min="512"
                    max="8192"
                    value={genDraft.contextLimit}
                    onChange={(e) =>
                      setGenDraft({...genDraft, contextLimit: Number(e.target.value)})
                    }
                    className="mt-1 w-full px-3 min-h-[40px] rounded-xl bg-slate-50 dark:bg-[#0B0D11] border border-slate-200 dark:border-slate-800 font-mono text-sm text-slate-900 dark:text-white"
                  />
                </label>
              </div>
            </section>
          </div>

          {/* Right Column: Web Synthesis, Sanity Test, Diagnostics, Mobile Packaging */}
          <div className="space-y-6">
            <section className="p-5 rounded-2xl bg-white dark:bg-[#14171F] border border-slate-200/90 dark:border-slate-800 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    Web Synthesis Proxy
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Active backend: {diagnostics?.webSearchProvider || 'checking…'} · Keys stay on
                    this device.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onSaveWebSettings(webDraft);
                    flashSaved('Web settings saved');
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-lg bg-slate-900 dark:bg-teal-600 text-white text-xs font-medium shrink-0"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Save</span>
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="block text-xs text-slate-600 dark:text-slate-400">
                  Topic focus
                  <select
                    value={webDraft.topic}
                    onChange={(e) =>
                      setWebDraft({
                        ...webDraft,
                        topic: e.target.value as WebSearchSettings['topic'],
                      })
                    }
                    className="mt-1 w-full px-3 min-h-[40px] rounded-xl bg-slate-50 dark:bg-[#0B0D11] border border-slate-200 dark:border-slate-800 text-sm text-slate-900 dark:text-white"
                  >
                    <option value="general">General</option>
                    <option value="news">News</option>
                    <option value="finance">Finance</option>
                  </select>
                </label>

                <label className="block text-xs text-slate-600 dark:text-slate-400">
                  Search depth
                  <select
                    value={webDraft.depth}
                    onChange={(e) =>
                      setWebDraft({
                        ...webDraft,
                        depth: e.target.value as WebSearchSettings['depth'],
                      })
                    }
                    className="mt-1 w-full px-3 min-h-[40px] rounded-xl bg-slate-50 dark:bg-[#0B0D11] border border-slate-200 dark:border-slate-800 text-sm text-slate-900 dark:text-white"
                  >
                    <option value="advanced">Advanced (Thorough)</option>
                    <option value="basic">Basic (Fast)</option>
                  </select>
                </label>
              </div>

              <div className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-4">
                {/* Master switch — instant effect, shared with the composer pill */}
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">
                      Web Search
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Master ON/OFF — enforced at execution, not just the UI.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={webEnabled}
                    onClick={onToggleWeb}
                    className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${
                      webEnabled ? 'bg-teal-600' : 'bg-slate-300 dark:bg-slate-700'
                    }`}
                  >
                    <span
                      className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                        webEnabled ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block text-xs text-slate-600 dark:text-slate-400">
                    Provider
                    <select
                      value={webDraft.provider}
                      onChange={(e) =>
                        setWebDraft({
                          ...webDraft,
                          provider: e.target.value as WebSearchProviderId,
                        })
                      }
                      className="mt-1 w-full px-3 min-h-[40px] rounded-xl bg-slate-50 dark:bg-[#0B0D11] border border-slate-200 dark:border-slate-800 text-sm text-slate-900 dark:text-white"
                    >
                      <option value="auto">Auto (priority fallback)</option>
                      <option value="tavily">Tavily</option>
                      <option value="serper">Serper (Google)</option>
                      <option value="brave">Brave Search</option>
                      <option value="searxng">SearXNG</option>
                      <option value="public-web">Public Web</option>
                    </select>
                  </label>
                  <div className="text-xs text-slate-500 dark:text-slate-400 self-end pb-2">
                    Auto order: Tavily → Serper → Brave → SearXNG → Public Web.
                    Server backend: {diagnostics?.webSearchProvider || 'checking…'}
                  </div>
                </div>

                <div className="space-y-2.5">
                  {SEARCH_PROVIDER_ROWS.map((row) => {
                    const cfg = webDraft.providers[row.id];
                    return (
                      <div
                        key={row.id}
                        className="p-3 rounded-xl bg-slate-50 dark:bg-[#0B0D11] border border-slate-200/80 dark:border-slate-800/80 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 dark:text-slate-200 min-h-[32px]">
                            <input
                              type="checkbox"
                              checked={cfg.enabled}
                              onChange={(e) => updateProvider(row.id, {enabled: e.target.checked})}
                              className="w-4 h-4 accent-teal-600"
                            />
                            <span>{row.label}</span>
                          </label>
                          <span
                            className={`text-[11px] font-medium ${
                              providerStatus(row.id) === PROVIDER_STATUS.configured ||
                              providerStatus(row.id) === PROVIDER_STATUS.always
                                ? 'text-teal-700 dark:text-teal-400'
                                : 'text-amber-600 dark:text-amber-400'
                            }`}
                          >
                            {providerStatus(row.id)}
                          </span>
                        </div>
                        {cfg.enabled && row.needsKey && (
                          <input
                            type="password"
                            autoComplete="off"
                            value={cfg.apiKey}
                            onChange={(e) => updateProvider(row.id, {apiKey: e.target.value})}
                            placeholder={row.hint}
                            className="w-full px-3 min-h-[40px] rounded-xl bg-white dark:bg-[#14171F] border border-slate-200 dark:border-slate-800 font-mono text-xs text-slate-900 dark:text-white"
                          />
                        )}
                        {cfg.enabled && row.needsEndpoint && (
                          <input
                            type="url"
                            inputMode="url"
                            autoComplete="off"
                            value={cfg.endpoint}
                            onChange={(e) => updateProvider(row.id, {endpoint: e.target.value})}
                            placeholder={row.hint}
                            className="w-full px-3 min-h-[40px] rounded-xl bg-white dark:bg-[#14171F] border border-slate-200 dark:border-slate-800 font-mono text-xs text-slate-900 dark:text-white"
                          />
                        )}
                        {!cfg.enabled && (
                          <p className="text-[11px] text-slate-400 dark:text-slate-500">{row.hint}</p>
                        )}
                      </div>
                    );
                  })}
                </div>

                <p className="text-[11px] text-slate-400 dark:text-slate-500 leading-relaxed">
                  API keys are stored only in this device&apos;s local storage and are sent solely to
                  your own Kitta server when searching — never to third parties or logs. Providers
                  without keys (Public Web, and the native Android bridge inside the APK) always
                  work without credentials.
                </p>
              </div>
            </section>

            <section className="p-5 rounded-2xl bg-white dark:bg-[#14171F] border border-slate-200/90 dark:border-slate-800 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    Model Quality Sanity Test
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Verifies arithmetic accuracy, coherence, and Indic script handling with temperature 0.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={testing || !activeModelId}
                  onClick={() => void handleRunTest()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] rounded-xl bg-teal-700 dark:bg-teal-600 text-white text-xs font-medium disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  {testing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <FlaskConical className="w-3.5 h-3.5" />
                  )}
                  <span>Run test</span>
                </button>
              </div>

              {sanityResult && (
                <div
                  className={`p-3.5 rounded-xl text-xs font-mono space-y-1.5 border ${
                    sanityResult.passed
                      ? 'bg-teal-50/70 dark:bg-teal-950/30 border-teal-200 dark:border-teal-900 text-teal-900 dark:text-teal-200'
                      : 'bg-rose-50/70 dark:bg-rose-950/30 border-rose-200 dark:border-rose-900 text-rose-900 dark:text-rose-200'
                  }`}
                >
                  {sanityResult.details.map((line, i) => (
                    <div key={i} className="break-words">
                      {line}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="p-5 rounded-2xl bg-white dark:bg-[#14171F] border border-slate-200/90 dark:border-slate-800 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                  <span>Runtime &amp; Storage</span>
                </h2>
                <button
                  type="button"
                  onClick={() => void onRefreshDiagnostics()}
                  aria-label="Refresh diagnostics"
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <RefreshCw className="w-4 h-4" />
                </button>
              </div>

              {diagnostics && (
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-xs">
                  <div>
                    <dt className="text-slate-500 dark:text-slate-400">Platform</dt>
                    <dd className="font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                      {diagnostics.platform}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500 dark:text-slate-400">WebGPU</dt>
                    <dd className="font-medium text-slate-900 dark:text-slate-100 mt-0.5 truncate">
                      {diagnostics.gpuAdapter}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500 dark:text-slate-400">Storage Used</dt>
                    <dd className="font-mono font-medium text-slate-900 dark:text-slate-100 mt-0.5 tabular-nums">
                      {diagnostics.storageUsedMB !== null
                        ? `${diagnostics.storageUsedMB} MB / ${diagnostics.storageQuotaMB ?? '—'} MB`
                        : 'Unavailable'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500 dark:text-slate-400">Offline Service Worker</dt>
                    <dd className="font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                      {diagnostics.serviceWorkerReady ? 'Active' : 'Registering'}
                    </dd>
                  </div>
                </dl>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void handleClearCache()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] rounded-xl border border-rose-200 dark:border-rose-900/60 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Clear staged model cache</span>
                </button>

                <button
                  type="button"
                  onClick={handleMarkOffline}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  {offlineVerified ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                  ) : (
                    <ShieldCheck className="w-3.5 h-3.5" />
                  )}
                  <span>{offlineVerified ? 'Offline check passed' : 'Mark offline check passed'}</span>
                </button>
              </div>
              {cacheNotice && (
                <p className="text-xs text-slate-600 dark:text-slate-400">{cacheNotice}</p>
              )}
            </section>

            <section className="p-5 rounded-2xl bg-white dark:bg-[#14171F] border border-slate-200/90 dark:border-slate-800 space-y-3">
              <div className="flex items-center gap-2">
                <Smartphone className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  Android APK &amp; iOS Installation
                </h2>
              </div>
              {isNativeApp ? (
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  You are running inside the installed <strong>Kitta Mobile AI</strong> Android app.
                  Native folder selection (<code className="font-mono">ACTION_OPEN_DOCUMENT_TREE</code>)
                  and offline IndexedDB storage are active.
                </p>
              ) : (
                <>
                  <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                    Download the ready-to-install signed Android APK directly from the project root,
                    or install as a fullscreen offline PWA on Android and iOS Safari. Zero secrets
                    are bundled in the APK or repository.
                  </p>
                  <div className="flex flex-col sm:flex-row gap-2.5">
                    <a
                      href="/kitta-mobile-ai.apk"
                      download="kitta-mobile-ai.apk"
                      className="inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[44px] rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-sm font-medium hover:opacity-90 transition-opacity whitespace-nowrap"
                    >
                      <Smartphone className="w-4 h-4 shrink-0" />
                      <span>Download Android APK</span>
                    </a>
                    {!isInstalled && (
                      <div className="flex-1">
                        <PWAInstallButton />
                      </div>
                    )}
                  </div>
                </>
              )}
            </section>
          </div>
        </div>
      </div>
    </div>
  );
};
