# KAMA Mobile AI — Android APK & iOS Packaging Guide

## Ready-to-Use Android APK
A signed, ready-to-install Android APK is prebuilt at the repository root:

- **`/kama-mobile-ai.apk`** (Package ID: `ai.kama.mobile`, minSdk 26 / Android 8.0+, targetSdk 34)
- Bundles the full KAMA Mobile AI web app locally over a secure `https://kama.local/` WebView origin with hardware acceleration, native Android multi-file picker, LiteParse Kannada & Devanagari support, and zero bundled secrets.
- Also downloadable directly from the running app in **Setup → Download Android APK** (`/kama-mobile-ai.apk`).

To rebuild `/kama-mobile-ai.apk` after code changes:
```bash
npm run build
bash scripts/build-apk.sh
```

## iOS Installation & Native Packaging
- **Instant iOS Install (PWA):** Open the app in Safari on iPhone or iPad → tap **Share** → **Add to Home Screen**.
- **Native Xcode Archive (macOS):**
```bash
npm install @capacitor/core @capacitor/cli @capacitor/ios
npm run build
npx cap add ios
npx cap sync ios
npx cap open ios
```

## Security
No API keys, `.env` secrets, or signing keystores are stored in this repository. Build-time signing keystores are generated ephemerally in `/tmp` outside the workspace.
