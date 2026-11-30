# Changelog

All notable changes to **Kitta Mobile AI** are documented in this file.

## [5.1.0] — Kitta Rebrand, Cleaner Mobile Viewport & Native Folder-Only Picker

### Added
- **Full Kitta Rebrand:** Updated app name, package ID (`ai.kitta.mobile`), Android origin (`https://kitta.local/`), APK filename (`kitta-mobile-ai.apk`), storage keys, and documentation to **Kitta Mobile AI**.
- **Native Android Folder-Only Picker (`ACTION_OPEN_DOCUMENT_TREE`):** Added `KittaAndroid` JavaScript bridge in `MainActivity.java` so **Files → Connect folder** and **Knowledge → Add folder** strictly open Android's system folder selector (`USE THIS FOLDER`) and read only direct files inside the selected folder (excluding subfolders) with LiteParse/UTF-8 extraction.
- **Multi-Portal Web Search & Active `Web Search: ON` Mode:** Server `/api/web-search` proxy supports `TAVILY_API_KEY`, `SERPER_API_KEY`, `BRAVE_SEARCH_API_KEY`, and `SEARXNG_URL` via server `.env` plus free built-in DuckDuckGo + Wikipedia search; Android APK adds native `KittaAndroid.webSearchJson` HTTPS search and optional self-hosted server proxy URL in **Setup → Web Search & Portals**.

### Fixed & Improved
- Fixed **Web Search: ON** gating so enabling Web Search searches live web sources across queries immediately instead of silently skipping prompts without temporal keywords, and prevented `kitta.local` asset interception on `/api/*`.
- Removed the redundant mobile top header bar (`"Files"` + `"Install on Android"`) so installed Android/iOS users get a clean, full-height mobile viewport without persistent install prompts.
- Hid the `"Download Android APK"` button inside **Setup** when already running inside the installed Android APK.

## [5.0.0] — Cross-Platform Android APK, iOS PWA, Deep Quality & Indic LiteParse

### Added
- **Ready-to-Use Android APK:** Native Android WebView host (`android-src/`) serving the production bundle locally with hardware acceleration, native picker integration, custom launcher icon, and APK Signature Scheme v2 & v3 verification.
- **iOS & Android Installable PWA:** Full Web App Manifest, Workbox offline service worker caching, safe-zone padded maskable Android icons, `apple-touch-icon.png`, and in-app install flow (`PWAInstallButton`).
- **Quality-First Reasoning (`Deep Quality`):** Default two-stage draft + verification refinement pass, low-temperature defaults (`0.15`), expanded token/context defaults (`1024` / `4096`), and a deterministic **Model Quality Sanity Test**.
- **Kannada (`ಕನ್ನಡ`) & Devanagari (`देवनागरी`) Support + LiteParse Engine (`src/lib/liteparse.ts`):**
  - On-device Unicode NFC document extraction for PDF, DOCX, XLSX, HTML, Markdown, CSV, JSON, and source code.
  - Full Unicode Indic tokenization and BM25 local retrieval (`src/lib/knowledge.ts`).
  - Native Kannada (`೦–೯`) and Devanagari (`०–९`) arithmetic evaluation and localized date/time tools (`src/lib/tools.ts`).
  - Automatic Kannada (`kn`) and Hindi (`hi`) Wikipedia routing for Indic web search queries.
  - `Noto Sans Kannada` and `Noto Sans Devanagari` typography integration.
- **Cross-Platform Device Vault:** IndexedDB-backed workspace files so iOS Safari and Firefox users can create, edit, import, and search files without relying exclusively on `showDirectoryPicker`.
- **Root Verification Suite (`test.ts`):** Automated checks covering secret hygiene, PWA assets, Indic math/time validation, Gemma context merging, LiteParse Unicode extraction, BM25 retrieval, live HTTP API validation, and APK binary/signature integrity.
- **Custom App Icon:** Generated brushed-titanium and mineral-teal Kitta emblem across Android APK mipmaps, iOS touch icon, PWA icons, and in-app branding.

### Fixed & Improved
- Removed all client-side API key inputs and `tavily.env` plaintext secret storage in favor of a secret-free server-side `/api/web-search` proxy with automatic public fallback.
- Replaced legacy globals and duplicate directory walkers with a modular React + TypeScript architecture.
- Fixed `webToggle` accessibility state (`aria-pressed`), Project AI `max_tokens` override bug, stale file handle handling, and streaming abort/stop cleanup.
- Replaced raw plain-text chat output with a safe React Markdown & copyable code-block renderer (`MarkdownMessage.tsx`).

## [4.3.0] — Fast Web Synthesis (Legacy Single-File HTML)
- Single-file Chromium/Bare Browser HTML implementation with WebLLM `0.2.86`, local `models/` scanning, File System Access workspace, basic keyword knowledge search, and client-side Tavily web synthesis.
