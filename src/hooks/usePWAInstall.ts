import {useEffect, useState} from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{outcome: 'accepted' | 'dismissed'; platform: string}>;
}

export interface KittaAndroidBridge {
  isNativeApp?: () => boolean;
  pickFolder?: (purpose: string) => void;
  restoreSavedFolder?: () => void;
  restoreSavedKnowledgeFolder?: () => void;
  openSubfolder?: (docId: string) => void;
  disconnectFolder?: () => void;
  takePendingFolderResult?: () => string | null;
  readFolderFile?: (relativePath: string) => string;
  readWorkspaceFile?: (relativePath: string) => string;
  scanWorkspaceModelsJson?: () => string;
  saveFile?: (relativePath: string, content: string) => boolean;
  webSearchJson?: (query: string) => string;
  saveExportedFile?: (fileName: string, mimeType: string, content: string) => boolean;
}

export function getKittaAndroidBridge(): KittaAndroidBridge | null {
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

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(() => isRunningInsideNativeApp());
  const [isNativeApp, setIsNativeApp] = useState(() => isRunningInsideNativeApp());
  const [isIOS, setIsIOS] = useState(false);
  const [isAndroid, setIsAndroid] = useState(false);

  useEffect(() => {
    const native = isRunningInsideNativeApp();
    setIsNativeApp(native);

    const isStandalone =
      native ||
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as {standalone?: boolean}).standalone === true;
    setIsInstalled(isStandalone);

    const ua = window.navigator.userAgent.toLowerCase();
    const iosDevice =
      /iphone|ipad|ipod/.test(ua) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    setIsIOS(iosDevice);
    setIsAndroid(/android/.test(ua));

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const install = async () => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const {outcome} = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      return true;
    }
    return false;
  };

  return {
    isInstallable: Boolean(deferredPrompt),
    isInstalled,
    isNativeApp,
    isIOS,
    isAndroid,
    install,
  };
}

export function useOnlineStatus() {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  return isOnline;
}
