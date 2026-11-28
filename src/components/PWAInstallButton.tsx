import React, {useState} from 'react';
import {Download, Share, Smartphone, X} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({compact = false}) => {
  const {isInstallable, isInstalled, isNativeApp, isIOS, isAndroid, install} = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  // Never show install prompts inside an installed APK or standalone PWA
  if (isInstalled || isNativeApp) {
    return null;
  }

  // Only render when browser natively offers install or on iOS Safari
  if (!isInstallable && !isIOS) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      await install();
      return;
    }
    setShowGuide(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className={`inline-flex items-center justify-center gap-2 rounded-xl font-medium transition-colors whitespace-nowrap shrink-0 min-h-[40px] ${
          compact
            ? 'px-3 py-2 text-xs bg-teal-700 text-white hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500'
            : 'w-full px-4 py-2.5 text-sm bg-teal-700 text-white hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500'
        }`}
      >
        <Download className="w-4 h-4 shrink-0" />
        <span>{isIOS ? 'Install on iOS' : isAndroid ? 'Install on Android' : 'Install App'}</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs p-0 sm:p-4"
          onClick={() => setShowGuide(false)}
        >
          <div
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl bg-white dark:bg-[#14171F] border border-slate-200 dark:border-slate-800 p-6 shadow-2xl pb-safe"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1.5 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto mb-4 sm:hidden" />
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                  Install Kitta Mobile AI
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Native fullscreen experience on Android and iOS
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Close install instructions"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="mt-5 space-y-4 text-sm text-slate-700 dark:text-slate-300">
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#0D1016] border border-slate-200/80 dark:border-slate-800">
                <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-slate-100">
                  <Share className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                  <span>iPhone &amp; iPad (Safari)</span>
                </div>
                <ol className="mt-2 space-y-1.5 text-xs leading-relaxed list-decimal list-inside text-slate-600 dark:text-slate-400">
                  <li>Open this app in Safari and tap the Share icon in the toolbar.</li>
                  <li>Scroll down and choose Add to Home Screen.</li>
                  <li>Tap Add to launch Kitta fullscreen with offline caching.</li>
                </ol>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#0D1016] border border-slate-200/80 dark:border-slate-800">
                <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-slate-100">
                  <Smartphone className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                  <span>Android (Chrome / Brave / Edge)</span>
                </div>
                <ol className="mt-2 space-y-1.5 text-xs leading-relaxed list-decimal list-inside text-slate-600 dark:text-slate-400">
                  <li>Tap the browser menu (three dots) in the top right.</li>
                  <li>Choose Install app or Add to Home screen.</li>
                  <li>Or download kitta-mobile-ai.apk directly from Setup.</li>
                </ol>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="mt-5 w-full min-h-[44px] rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-medium text-sm hover:opacity-90 transition-opacity"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </>
  );
};
