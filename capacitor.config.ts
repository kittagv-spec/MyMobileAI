// Capacitor configuration for compiling native Android (.apk) and iOS (.ipa) packages
// See MOBILE_BUILD.md for local Android Studio / Xcode packaging steps.
const config = {
  appId: 'ai.kitta.mobile',
  appName: 'Kitta Mobile AI',
  webDir: 'dist',
  bundledWebRuntime: false,
  server: {
    androidScheme: 'https',
    iosScheme: 'https',
  },
  android: {
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
  ios: {
    contentInset: 'automatic',
    allowsLinkPreview: false,
    scrollEnabled: true,
  },
};

export default config;
