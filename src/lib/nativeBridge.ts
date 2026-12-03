// Shared bridge contract between the web bundle and the Android WebView host.
// Keeping this file free of React/browser-only imports lets both the UI hooks
// and the inference layer use it safely.

export interface KittaNativeInferenceBridge {
  /** True when a native (non-WebGPU) inference backend is bundled and ready. */
  isNativeInferenceAvailable?: () => boolean;
  /** Load a GGUF file by its app-private filesystem path. */
  loadNativeModel?: (modelPath: string, contextLimit: number) => boolean;
  /** Open Android document picker for a GGUF model. */
  selectNativeModel?: () => void;
  /** Load a GGUF model directly from a connected workspace relative path. */
  loadNativeModelFromWorkspace?: (relativePath: string, contextLimit: number) => void;
  unloadNativeModel?: () => void;
  /** Start a streaming generation. Tokens arrive via __kittaOnNativeToken. */
  generateNative?: (requestJson: string) => boolean;
  interruptNativeGeneration?: () => void;
}

export interface KittaAndroidBridge extends KittaNativeInferenceBridge {
  isNativeApp?: () => boolean;
  pickFolder?: (purpose: string) => void;
  restoreSavedFolder?: () => void;
  saveFile?: (relativePath: string, content: string) => boolean;
  /**
   * Synchronous native web search (Wikipedia + DuckDuckGo over HTTPS).
   * Returns a pending JSON marker {status:'pending',requestId:'...'} immediately;
   * results arrive asynchronously via window.__kittaOnWebSearchResult(requestId, jsonPayload).
   * Runs on a background thread on the native side â€” never blocks the WebView UI thread.
   */
  webSearchJson?: (query: string, maxResults: number) => string;
  /**
   * Register a callback for async web-search results delivered by the native bridge.
   * The callback receives (requestId: string, jsonPayload: string).
   */
  onWebSearchResult?: (requestId: string, jsonPayload: string) => void;
  /**
   * On-demand read of a lazily-scanned workspace file. Returns a JSON string:
   * {path, size, encoding: 'utf8'|'base64', content} or {error: string}.
   */
  readWorkspaceFile?: (relativePath: string) => string;
  /**
   * Download an HTTPS URL and write it to a file in the connected workspace.
   * Returns true on success. Runs on a background thread on the native side.
   */
  downloadFile?: (url: string, relativePath: string) => boolean;
}

export function getKittaAndroidBridge(): KittaAndroidBridge | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {KittaAndroid?: KittaAndroidBridge};
  return win.KittaAndroid || null;
}

export function isRunningInsideNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  const bridge = getKittaAndroidBridge();
  if (bridge?.isNativeApp?.()) return true;
  if (window.location.hostname === 'kitta.local') return true;
  const ua = window.navigator.userAgent || '';
  if (/\bwv\b/i.test(ua) && /android/i.test(ua)) return true;
  return false;
}

export function isNativeInferenceAvailable(): boolean {
  const bridge = getKittaAndroidBridge();
  if (!bridge?.isNativeInferenceAvailable) return false;
  try {
    return Boolean(bridge.isNativeInferenceAvailable());
  } catch {
    return false;
  }
}
