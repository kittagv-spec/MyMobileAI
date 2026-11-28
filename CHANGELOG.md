# Changelog

All notable changes to **KAMA Mobile AI** are documented in this file.

## [5.0.0] — Cross-Platform Android APK, iOS PWA, Deep Quality & Indic LiteParse

### Added
- **Ready-to-Use Android APK (`kama-mobile-ai.apk`):** Native Android WebView host (`android-src/`) serving the production bundle securely over `https://kama.local/` with hardware acceleration, native multi-file picker, custom launcher icon, and APK Signature Scheme v2 & v3 verification.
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
- **Custom KAMA App Icon:** Generated brushed-titanium and mineral-teal KAMA emblem across Android APK mipmaps, iOS touch icon, PWA icons, and in-app branding.

### Fixed & Improved
- Removed all client-side API key inputs and `tavily.env` plaintext secret storage in favor of a secret-free server-side `/api/web-search` proxy with automatic public fallback.
- Replaced fragile dual-script `window.kama*` globals and duplicate `walk()` definitions with a modular React + TypeScript architecture.
- Fixed `webToggle` accessibility state (`aria-pressed`), Project AI `max_tokens` override bug, stale file handle handling, and streaming abort/stop cleanup.
- Replaced raw plain-text chat output with a safe React Markdown & copyable code-block renderer (`MarkdownMessage.tsx`).

## [4.3.0] — Fast Web Synthesis (Legacy Single-File HTML)
- Single-file Chromium/Bare Browser HTML implementation with WebLLM `0.2.86`, local `models/` scanning, File System Access workspace, basic keyword knowledge search, and client-side Tavily web synthesis.
