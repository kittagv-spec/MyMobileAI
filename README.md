# Kitta Mobile AI

**A local-first, quality-focused Android, iOS, and desktop AI agent powered by on-device WebGPU inference, multilingual LiteParse document indexing (English, Kannada `ಕನ್ನಡ`, and Devanagari `देवनागरी`), and Fast Web Synthesis.**

---

## Highlights

- **On-Device WebGPU AI (Offline-Capable):** Run quantized LLMs locally via WebLLM (`0.2.86`) directly on Android, iOS, and desktop GPUs with cached model weights and zero cloud lock-in.
- **Quality-First Reasoning (`Deep Quality`):** Prioritizes accuracy, completeness, and structure over haste using a configurable two-stage draft + self-verification pass, low-temperature defaults (`0.15`), generous token budgets, and a deterministic **Model Quality Sanity Test**.
- **Native Kannada & Devanagari Support:**
  - Crisp typography with `Noto Sans Kannada` and `Noto Sans Devanagari`.
  - **LiteParse On-Device Engine** extracts structured text from **PDF, DOCX, XLSX, HTML, Markdown, CSV, JSON, and source code** with full Unicode NFC normalization so Kannada (`ಒತ್ತಕ್ಷರ`) and Devanagari (`संयुक्ताक्षर`) stay intact.
  - Unicode-aware **BM25 local retrieval** supports English, Kannada, and Devanagari queries across your private Knowledge Base.
  - Instant 0ms local tools evaluate English, Kannada (`೦–೯`), and Devanagari (`०–९`) arithmetic and localized date/time queries offline.
- **Fast Web Synthesis (Zero Secrets Required):** Server-side `/api/web-search` proxy supports optional `TAVILY_API_KEY`, `SERPER_API_KEY`, `BRAVE_SEARCH_API_KEY`, or `SEARXNG_URL` when configured in `.env`, and automatically uses public Wikipedia (`kn`, `hi`, `en`) + DuckDuckGo—plus a native `KittaAndroid.webSearchJson` bridge inside the Android APK.
- **Cross-Platform Android & iOS Ready:**
  - **Prebuilt Signed Android APK** at the repository root (`kitta-mobile-ai.apk`).
  - **True Android Folder-Only Picker (`ACTION_OPEN_DOCUMENT_TREE`):** **Connect folder** (Files) and **Add folder** (Knowledge) open Android's native directory selector (`USE THIS FOLDER`) with persistent permissions—never falling back to file selection.
  - **Installable Offline PWA** for Android Chrome and iOS Safari with custom generated Kitta app icons (`apple-touch-icon.png`, `pwa-192x192.png`, `pwa-512x512.png`, and safe-zone padded `pwa-maskable-512x512.png`). Install banners stay automatically hidden once installed.
  - Dual-mode **Workspace**: native Android SAF / File System Access API folder connection + built-in **Device Vault** (IndexedDB) for full iOS Safari compatibility.
- **Privacy & Secret Hygiene:** No API keys, `.env` secrets, or signing keystores are stored in the repository or bundled into the APK.

---

## Quick Start: Mobile Installation

### 1. Android (Ready-to-Use APK)
A signed, zipaligned Android APK is included directly at the repository root:

- **File:** `kitta-mobile-ai.apk` (Android 8.0+ / minSdk 26, targetSdk 34, APK Signature Scheme v2 & v3 verified)
- **Install:** Download `kitta-mobile-ai.apk` onto your Android device (or tap **Download Android APK** inside the web app's **Setup** tab) and open it to install.
- **Standalone Architecture:** Hosts the compiled Kitta web bundle locally over a secure `https://kitta.local/` WebView origin with hardware acceleration, persistent IndexedDB storage, a native `KittaAndroid` folder-only Storage Access Framework bridge (`ACTION_OPEN_DOCUMENT_TREE`), and multi-file import (`onShowFileChooser`).

### 2. iOS (iPhone & iPad) & Android PWA
1. Open the deployed web app in **Safari** (iOS) or **Chrome / Brave / Edge** (Android).
2. Tap the in-app **Install App** button, or on iOS tap **Share → Add to Home Screen**.
3. Launch Kitta fullscreen from your home screen with offline service worker caching.

For native Xcode (`.ipa`) archiving or rebuilding the Android APK locally, see [`MOBILE_BUILD.md`](./MOBILE_BUILD.md).

---

## How to Use Kitta Mobile AI

### 1. First Launch & Loading an On-Device Model
1. Open the app and navigate to the **Models** tab.
2. Pick a model matched to your device's RAM (for best English, Kannada, and Devanagari quality, select **Qwen 2.5 3B Instruct** or **Gemma 2 2B Instruct**; for 6 GB phones, select **Llama 3.2 1B Instruct**).
3. Tap **Load model**. Weights download once and are cached on-device for subsequent offline sessions.
4. Go to **Setup → Model Quality Sanity Test → Run test** to verify clean arithmetic and coherent output on your device's GPU.

### 2. Chatting with Deep Quality, Web Search & Knowledge
- **Deep Quality (ON by default):** Runs a two-stage draft + verification pass on your loaded model to improve factual consistency, script accuracy, and formatting—even if it takes a few extra seconds. Tap the red **Stop** button at any time to halt generation and keep the partial answer.
- **Web Search: ON / `/web` command:** When **Web Search: ON** is active in Chat, Kitta fetches live web sources for your queries automatically; prefix with `/local` (or toggle **Web Search: OFF**) for strict offline inference, or `/web` to force live search (e.g., `/web ಕರ್ನಾಟಕದ ಇತಿಹಾಸ`). Citations appear as `[W1]`, `[W2]` with expandable source cards. Choose your preferred portal or optional server proxy URL in **Setup → Web Search & Portals**.
- **Strict Offline `/local` command:** Prefix any prompt with `/local` to force strictly on-device reasoning without web lookups.
- **Knowledge toggle:** Enable **Knowledge** in the composer bar to ground standard Chat replies in your locally indexed documents (`[K1]`, `[K2]`).
- **Instant 0ms Local Tools (No Model Needed):** Works immediately even before a GPU model loads:
  - English math: `(1480 * 1.18) + (2400 * 15%)`
  - Kannada numerals: `೨೫೦ * ೧೨`
  - Devanagari numerals: `(२५० * १८) + १५%`
  - Localized time/date: `What is the current time?`, `ಈಗ ಸಮಯ ಎಷ್ಟು?`, `अभी क्या समय है?`

### 3. Indexing Kannada, Devanagari & English Documents (LiteParse)
1. Open the **Knowledge** tab.
2. Tap **Add files** (works on iOS Safari, Android, and Desktop) or **Add folder** (opens Android's native `ACTION_OPEN_DOCUMENT_TREE` folder picker in the APK or `showDirectoryPicker` on Desktop Chrome/Edge to index only the direct files in the selected folder).
3. Supported formats: `PDF`, `DOCX`, `XLSX`, `MD`, `TXT`, `HTML`, `CSV`, `JSON`, and source code (up to 12 MB in browser, 8 MB via Android SAF).
4. Use **Search Local Index** to preview matching chunks and BM25 relevance scores in English, Kannada (`ಕನ್ನಡ`), or Devanagari (`देवनागरी`)—zero bytes ever leave your phone.

### 4. Editing Files & Asking Project AI
1. Open the **Files** tab to browse the built-in **Device Vault** (works natively on iOS and Android) or tap **Connect folder** (native Android folder-only picker in the APK, or `showDirectoryPicker` on Desktop Chromium) to bind a physical workspace folder.
2. Create, import, edit, and save files directly in the editor—saved changes sync automatically back to your device folder / vault and update the local Knowledge index.
3. Ask questions in **Project AI** to get code reviews, summaries, or grounded answers referencing the open file and indexed knowledge.

### 5. Customizing Behavior & Theme
- Open **Setup** to switch between **Light** and **Dark** themes, edit the **System Prompt** or **Persistent Memory**, adjust **Temperature / Max Tokens / Context Window**, inspect **Runtime & Storage** diagnostics, or clear staged WebLLM caches.

---

## Core Modules

| Section | Capabilities |
| :--- | :--- |
| **Chat** | Streaming on-device chat with Stop/Abort, **Deep Quality** two-pass verification, **Web Search** (`[W1]`, `[W2]` citations), **Knowledge** grounding (`[K1]`, `[K2]` citations), Markdown + copyable code blocks, **Download Chat** formatted Markdown (`.md`) export, multi-session History drawer with JSON export, and `/web` or `/local` command prefixes. |
| **Models** | Quality-ranked WebLLM mobile models with VRAM specs, live download/compile progress, full searchable WebLLM catalogue toggle, model unloading, and local workspace `models/` package scanner. |
| **Files** | Cross-platform Device Vault (iOS & Android) + native folder connection (Chromium), file search, live editor with Save/Create/Delete, and **Project AI** grounded in the active file and Knowledge Base. |
| **Knowledge** | On-device **LiteParse** document extractor (`PDF`, `DOCX`, `XLSX`, `MD`, `TXT`, `HTML`, `CSV`, `JSON`, code) with selected-folder (top-level) and multi-file import, cancellation, error reporting, and a live Unicode BM25 search tester. |
| **Setup** | Light/Dark theme switcher, System Prompt & Persistent Memory (`memory.md`) editors, generation tuning (`temperature`, `topP`, `maxTokens`, `repetitionPenalty`, `contextLimit`), Web Synthesis preferences, Model Quality Sanity Test, cache cleanup, and runtime diagnostics. |

### Recommended On-Device Models

| Model | Approx. GPU VRAM | Best For |
| :--- | :---: | :--- |
| **Qwen 2.5 3B Instruct** | ~2.5 GB | Highest coding, reasoning, and multilingual quality (English, Kannada, Devanagari) |
| **Gemma 2 2B Instruct** | ~1.9 GB | Strong Indic tokenizer for crisp Kannada and Devanagari prose |
| **Llama 3.2 3B Instruct** | ~2.3 GB | Multi-turn instruction following and structured synthesis |
| **Qwen 2.5 1.5B Instruct** | ~1.6 GB | Balanced everyday mobile quality for local RAG and summaries |
| **Llama 3.2 1B Instruct** | ~880 MB | Fast startup on 6 GB RAM phones |
| **Qwen 2.5 0.5B Instruct** | ~945 MB | Ultra-lightweight offline fallback |

---

## Local Development

### Prerequisites
- Node.js 20+
- npm

### Setup & Run
```bash
npm install
cp .env.example .env
npm run dev
```
Open `http://localhost:3000`.

### Environment Variables (`.env.example`)
```bash
APP_URL="http://localhost:3000"

# Optional server-side web search portal keys (never commit real secrets).
# Leave blank to use built-in free public web search (DuckDuckGo + Wikipedia).
TAVILY_API_KEY=""
SERPER_API_KEY=""
BRAVE_SEARCH_API_KEY=""
SEARXNG_URL=""
```

### Build & Lint
```bash
npm run lint   # TypeScript type-check (tsc --noEmit)
npm run build  # Production Vite + PWA Service Worker build (dist/)
npm start      # Serve production build via Express
```

---

## Testing & Verification

Run the automated root verification suite:

```bash
npm test
```

`test.ts` validates:
- **Secret Hygiene:** Ensures no API keys or private tokens exist in source files and `.gitignore` blocks `.env*` and signing keystores.
- **PWA & Mobile Assets:** Verifies valid PNG signatures on Android/iOS icons, `capacitor.config.ts`, and `MOBILE_BUILD.md`.
- **Math & Invalid Input Handling:** Verifies English, Kannada (`೦–೯`), and Devanagari (`०–९`) arithmetic plus safe rejection of division by zero and malformed expressions.
- **Multilingual Intents & Commands:** Verifies English, Kannada, and Devanagari time/date queries, `/web` & `/local` prefixes, and freshness triggers.
- **Context & Gemma Role Merging:** Confirms alternating turn enforcement and system-prompt merging for Gemma models.
- **LiteParse & BM25 Retrieval:** Validates Unicode NFC preservation across Kannada/Devanagari documents and accurate BM25 ranking.
- **Live Server API Validation:** Checks `/api/health`, HTTP `400` validation on empty queries, and Kannada search routing when the server is running.
- **Android APK Integrity & Rebranding Guardrails:** Verifies `kitta-mobile-ai.apk` ZIP structure, `AndroidManifest.xml`, `classes.dex`, `resources.arsc`, bundled `assets/www/index.html`, launcher mipmaps, APK Signature Scheme v2/v3 block, consistent Kitta branding, mobile top-bar removal, and `ACTION_OPEN_DOCUMENT_TREE` folder-only enforcement.

---

## Rebuilding the Android APK

To recompile and re-sign `kitta-mobile-ai.apk` after editing the app (requires JDK 17+ and Android SDK 34 build tools):

```bash
npm run build
bash scripts/build-apk.sh
```

> Build-time signing keystores are generated ephemerally in `/tmp` and are never stored inside this repository.

---

## Project Structure

```text
.
├── kitta-mobile-ai.apk         # Ready-to-install signed Android APK
├── test.ts                     # Root automated verification & regression test suite
├── server.ts                   # Express server + secret-free /api/web-search proxy & APK route
├── capacitor.config.ts         # Native Android/iOS Capacitor configuration
├── MOBILE_BUILD.md             # Android APK & iOS Xcode build guide
├── CHANGELOG.md                # Release history (V4.3.0 -> V5.1.0)
├── SECURITY.md                 # Privacy architecture & secret hygiene policy
├── scripts/
│   └── build-apk.sh            # Android SDK 34 aapt2/d8/zipalign/apksigner build script
├── android-src/                # Native Android WebView host (MainActivity.java, Manifest, Theme)
├── public/                     # PWA vector & PNG icons (Android maskable + iOS apple-touch-icon)
└── src/
    ├── App.tsx                 # Responsive mobile/desktop shell & Deep Quality agent pipeline
    ├── types.ts                # Shared TypeScript interfaces
    ├── hooks/
    │   └── usePWAInstall.ts    # Android/iOS PWA installation & online status hooks
    ├── lib/
    │   ├── liteparse.ts        # On-device Unicode NFC parser (PDF, DOCX, XLSX, HTML, MD, TXT)
    │   ├── knowledge.ts        # Indic-aware Unicode BM25 chunking & retrieval engine
    │   ├── webllm.ts           # WebLLM runtime loader, model catalog, sanity test & diagnostics
    │   ├── tools.ts            # Indic numeral math, localized time/date & context trimmer
    │   └── storage.ts          # IndexedDB Device Vault & local settings persistence
    └── components/
        ├── ChatView.tsx        # Chat workspace, Deep Quality/Web/Knowledge toggles & History drawer
        ├── ModelsView.tsx      # On-device model roster, progress tracker & workspace scanner
        ├── FilesView.tsx       # Cross-platform workspace explorer, editor & Project AI
        ├── KnowledgeView.tsx   # LiteParse importer & live Unicode BM25 search tester
        ├── SetupView.tsx       # Prompts, generation tuning, sanity test, diagnostics & APK download
        ├── MarkdownMessage.tsx # Safe React Markdown & copyable code renderer
        └── PWAInstallButton.tsx# In-app install prompt & iOS Safari guide
```

---

## Privacy & Security

- **Local-First by Design:** All chat history, persistent memory, workspace files, and Knowledge Base chunks remain on your device in IndexedDB / local storage.
- **No Document Uploads:** Knowledge Base documents are parsed and searched 100% locally on the device; only explicit web search queries are sent when Web Search is enabled.
- **Zero Secrets Committed:** No API keys, credentials, or release keystores are included in the repository or compiled APK.

---

## Troubleshooting

- **Android blocks APK install ("Install unknown apps"):** Open **Settings → Apps → Special app access → Install unknown apps** and allow your browser or file manager, then tap `kitta-mobile-ai.apk` again.
- **WebGPU unavailable on older phones:** Enable WebGPU in browser flags if supported, or continue using Instant Local Tools, Knowledge BM25 search, and `/web` Web Synthesis without a local GPU model.
- **Model crashes or restarts on 4–6 GB RAM phones:** Switch to **Llama 3.2 1B Instruct** or **Qwen 2.5 0.5B Instruct** and set **Context window** to `2048` in **Setup**, then clear staged caches via **Setup → Clear staged model cache**.
- **Complex CMap Indic PDFs:** LiteParse extracts embedded UTF-8/UTF-16 PDF streams offline and automatically uses `pdf.js` when online for complex custom-encoded Kannada/Devanagari PDF fonts.

