# Kitta Mobile AI — Android APK & iOS Packaging Guide

This guide covers installing the prebuilt Android APK, rebuilding the APK locally from source, and packaging Kitta Mobile AI for iOS.

---

## 1. Ready-to-Use Android APK (Prebuilt)

A signed, zipaligned Android APK is ready at the repository root:

- **File:** `kitta-mobile-ai.apk`
- **Package ID:** `ai.kitta.mobile`
- **Version:** `5.1.0` (versionCode `510`)
- **Compatibility:** Android 8.0+ (`minSdkVersion 26`, `targetSdkVersion 34`)
- **Signatures:** Verified APK Signature Scheme v2 & v3
- **Runtime Host:** Native `MainActivity.java` serving the compiled web bundle locally over `https://kitta.local/` with hardware acceleration, persistent IndexedDB storage, standalone Kannada/Devanagari/English Wikipedia fallback, a native `KittaAndroid` folder-only Storage Access Framework bridge (`ACTION_OPEN_DOCUMENT_TREE`), and multi-file chooser (`onShowFileChooser`).

### Installing on an Android Phone
1. Transfer `kitta-mobile-ai.apk` to your phone (or open the web app and tap **Setup → Download Android APK**).
2. Tap the `.apk` file to install. If prompted, allow **Install unknown apps** for your browser or file manager.

---

## 2. Rebuilding `kitta-mobile-ai.apk` from Source

### Prerequisites
- Node.js 20+
- OpenJDK 17+ (`javac`, `keytool`)
- Android SDK Platform 34 (`platforms;android-34`) and Build Tools 34.0.0 (`build-tools;34.0.0`: `aapt2`, `d8`, `zipalign`, `apksigner`)
- Set `ANDROID_SDK_ROOT` if your SDK is not located at `/tmp/android-sdk`

### Build Commands
```bash
npm install
npm run build
ANDROID_SDK_ROOT=/path/to/android-sdk bash scripts/build-apk.sh
```

The script compiles resources, packages `dist/` into `assets/www/`, generates mipmap launcher icons from the Kitta artwork, compiles `MainActivity.java` to `classes.dex`, zipaligns, signs using an ephemeral keystore in `/tmp`, and verifies the signature with `apksigner verify`.

### Optional: Building with Capacitor + Android Studio
If you prefer managing a full Gradle project in Android Studio:
```bash
npm install @capacitor/core @capacitor/cli @capacitor/android
npm run build
npx cap add android
npx cap sync android
npx cap open android
```

---

## 3. iOS Installation & Xcode Packaging

### Instant iOS Install (No Mac Required)
1. Open the hosted Kitta Mobile AI URL in **Safari** on iPhone or iPad.
2. Tap the **Share** button → **Add to Home Screen**.
3. Launch fullscreen with offline service worker caching and the built-in IndexedDB **Device Vault**.

### Native iOS Archive (macOS + Xcode)
```bash
npm install @capacitor/core @capacitor/cli @capacitor/ios
npm run build
npx cap add ios
npx cap sync ios
npx cap open ios
```
Select your Apple Developer signing team in Xcode and archive for TestFlight or App Store distribution.

---

## 4. Security & Signing Key Policy
- Never commit `.keystore`, `.jks`, `.p12`, `.mobileprovision`, or `.env` files to GitHub.
- `scripts/build-apk.sh` generates its signing keystore ephemerally in `/tmp` outside the repository.
- For Google Play release distribution, sign `aligned.apk` locally with your own protected release keystore stored outside the repo.
