# MyMobileAI — Fixlist

**Source:** `MyMobileAI` (`v5.1.0`, `ai.kitta.mobile`)  
**Purpose:** Track the identified defects and verification work one item at a time.  
**Scope:** Repairs to the existing application; no redesign or unrelated refactoring.

## Status legend

- [ ] Not started
- [x] Completed and verified
- [~] Implemented, verification pending
- [!] Blocked / requires clarification

> Do not mark an item complete until its stated verification check has passed.

### Current External Validation Status
- **Automated regression & build verification:** Passed (`npm test`, `npm run lint`, `npm run build`, signed `kitta-mobile-ai.apk` with forward-slash ZIP paths verified)
- **Android device validation:** Pending
- **Actual concurrent GPU load testing:** Pending

---

## Phase 1 — Knowledge Base persistence reliability

### FIX-01 — Stop silently swallowing Knowledge Base storage failures
- **Priority:** P1 — Critical
- **Status:** [x] Completed and verified
- **File:** `src/lib/storage.ts`
- **Finding:** `idbSet()` catches storage/transaction errors and suppresses them. Callers can be led to believe data was saved when it was not.
- **Required change:**
  1. Make failures in the Knowledge Base persistence path observable to the caller.
  2. Propagate IndexedDB transaction failures and relevant storage errors.
  3. Preserve graceful handling only where it is explicitly appropriate for non-critical data.
  4. Do not introduce unrelated storage refactoring.
- **Acceptance criteria:**
  - A failed Knowledge Base write rejects/reports failure.
  - The UI does not report successful persistence after a failed write.
  - Existing successful storage behaviour remains intact.
- **Verification:**
  - [x] Inspect the changed code path.
  - [x] Run relevant tests.
  - [x] Simulate or force a storage write failure and confirm it is surfaced.

### FIX-02 — Wait for Knowledge Base persistence before reporting indexing completion
- **Priority:** P1 — Critical
- **Status:** [~] Implemented, verification pending (automated tests passed; physical restart check pending)
- **File:** `src/App.tsx`
- **Finding:** Some indexing paths invoke `saveKnowledgeChunks()` without awaiting completion.
- **Required change:**
  1. Calculate the merged chunk collection.
  2. Persist it and await successful completion.
  3. Update application state in a consistent sequence.
  4. Display success only after persistence is confirmed.
  5. Apply consistently to file imports and folder indexing paths that save Knowledge Base chunks.
- **Acceptance criteria:**
  - Indexing completion is not reported before persistence succeeds.
  - Storage failure produces a failure status rather than a success status.
  - UI chunk counts correspond to the persisted result.
- **Verification:**
  - [x] Test successful indexing (automated regression test).
  - [x] Test a failed persistence operation (automated regression test).
  - [ ] Restart the app on a physical Android/browser device and confirm indexed data remains available.

### FIX-03 — Make Workspace-to-Knowledge sync persistence reliable
- **Priority:** P1 — Critical
- **Status:** [~] Implemented, verification pending (automated tests passed; physical restart check pending)
- **File:** `src/App.tsx`
- **Finding:** Workspace sync launches `saveKnowledgeChunks()` without awaiting it, then may report that sync is complete.
- **Required change:**
  1. Apply the persistence sequencing established in FIX-02.
  2. Await the write before displaying sync success.
  3. Avoid creating a separate sync framework.
- **Acceptance criteria:**
  - Workspace sync success is displayed only after persistence is confirmed.
  - Failed saves are surfaced.
  - Existing Workspace/Knowledge Base behaviour is retained.
- **Verification:**
  - [x] Run a successful Workspace sync check (code & regression tests).
  - [ ] Restart the app on a physical device and verify synced chunks.
  - [x] Confirm failure is visible if storage fails.

---

## Phase 2 — Android Knowledge folder persistence

### FIX-04 — Persist and restore the selected Android Knowledge folder
- **Priority:** P1 — Critical
- **Status:** [~] Implemented, verification pending (Android device validation pending)
- **File:** `android-src/src/ai/kitta/mobile/MainActivity.java`
- **Finding:** The selected Workspace folder URI is saved/restored, but the Knowledge folder URI is not independently persisted/restored.
- **Required change:**
  1. Add a separate preference key for the Knowledge folder URI.
  2. Persist the URI when a Knowledge folder is selected.
  3. Preserve the existing persisted URI permissions.
  4. Restore the Workspace and Knowledge folders independently on startup.
  5. Ensure restored Knowledge-folder results are delivered using the Knowledge purpose, not the Workspace purpose.
  6. Preserve existing Workspace restoration behaviour.
- **Acceptance criteria:**
  - Workspace and Knowledge folder URIs are stored separately.
  - Knowledge folder restoration does not overwrite or impersonate Workspace restoration.
  - Existing permission handling remains valid.
- **Verification:**
  - [ ] Select a Knowledge folder on an Android device.
  - [ ] Fully close and restart the app on Android.
  - [ ] Confirm the Knowledge folder is restored on Android.
  - [ ] Confirm Workspace restoration still works on Android.
  - [x] Confirm folder contents are delivered via FIFO queue to the correct JavaScript handler (`test.ts`).

---

## Phase 3 — Scan completeness and progress accuracy

### FIX-05 — Report Android folder scan truncation and skipped files
- **Priority:** P2 — High
- **Status:** [~] Implemented, verification pending (Android device validation pending)
- **File:** `android-src/src/ai/kitta/mobile/MainActivity.java`
- **Finding:** Android scanning has depth/file-count limits, but scan truncation is not clearly reported.
- **Existing limits noted in audit:** Maximum scan count of 200 files; files larger than 8 MB are skipped; 24 MB safe knowledge payload budget; direct single-folder scan without unintended subfolder recursion.
- **Required change:**
  1. Keep existing limits initially.
  2. Report the number of files discovered/processed/skipped where available.
  3. Report whether the file-count limit was reached.
  4. Report whether the depth limit was reached.
  5. Report relevant skip reasons.
  6. Deliver scan-status information to the UI without unnecessarily changing the scanning architecture.
- **Acceptance criteria:**
  - Users can distinguish a complete scan from a truncated scan.
  - Skipped files/limits are not silently presented as a complete index.
  - Existing resource limits remain in place unless a separate test justifies changing them.
- **Verification:**
  - [ ] Test a folder that exceeds the file-count limit on Android.
  - [ ] Test nested folders beyond the direct folder scope on Android.
  - [ ] Test files exceeding the size limit on Android.
  - [x] Verify the reporting payload fields and UI rendering logic (`test.ts`).

### FIX-06 — Report browser folder scan truncation
- **Priority:** P2 — High
- **Status:** [~] Implemented, verification pending (automated tests passed; manual large-folder browser test pending)
- **File:** `src/App.tsx`
- **Finding:** Browser folder scanning uses scan limits but does not clearly report incomplete scanning.
- **Required change:**
  1. Keep existing limits initially.
  2. Report scan-limit and depth-limit conditions.
  3. Report files processed and skipped where available.
  4. Make scan completeness visible to the user.
- **Acceptance criteria:**
  - Incomplete scans are identified as incomplete.
  - Existing browser folder handling is retained.
  - Scan reporting is consistent in meaning with Android reporting.
- **Verification:**
  - [ ] Test a folder exceeding the file-count limit in browser.
  - [ ] Test nested folders in browser.
  - [x] Verify the scan status logic (`test.ts`).

### FIX-07 — Correct progress and completion status when indexing is cancelled
- **Priority:** P2 — High
- **Status:** [~] Implemented, verification pending (automated tests passed; manual mid-flight cancellation check pending)
- **File:** `src/App.tsx`, `src/components/KnowledgeView.tsx`
- **Finding:** Some progress/completion updates use the total selected file count even if processing stopped early.
- **Required change:**
  1. Track actual processed count.
  2. Distinguish discovered, processed, successfully indexed, failed and skipped files where supported by the existing flow.
  3. Clearly mark cancelled/partial indexing.
  4. Do not display full completion counts after cancellation.
- **Acceptance criteria:**
  - Counts reflect actual work.
  - Cancellation is not represented as successful completion.
  - Partial results, if retained, are clearly identified.
- **Verification:**
  - [ ] Cancel indexing midway on a real device/browser.
  - [x] Verify actual processed counts in code and regression tests.
  - [x] Verify partial/cancelled status handling in UI (`KnowledgeView.tsx`).
  - [x] Confirm already persisted valid results remain usable.

---

## Phase 4 — Model runtime diagnostics and lifecycle

> These items are runtime risks from the source audit, not confirmed device failures. Validate before making broad changes.

### FIX-08 — Improve WebGPU initialization and model-load diagnostics
- **Priority:** P3 — Medium
- **Status:** [~] Implemented, verification pending (automated unit tests passed; real WebGPU hardware check pending)
- **File:** `src/lib/webllm.ts`
- **Finding:** WebGPU/model initialization depends on runtime capabilities and may fail for different reasons that need clearer differentiation.
- **Required change:**
  1. Distinguish WebGPU unavailable from adapter acquisition failure.
  2. Report model initialization/load errors clearly.
  3. Report download/cache failures distinctly where practical.
  4. Avoid leaving the model/runtime in a partially initialized state after failure.
  5. Keep existing model selection and inference architecture.
- **Acceptance criteria:**
  - Errors identify the relevant initialization stage.
  - Failed initialization can be recovered from without restarting the application where feasible.
  - No unsupported-device failure is falsely reported as a successful model load.
- **Verification:**
  - [ ] Test on a physical device with usable WebGPU.
  - [x] Test unavailable WebGPU / null adapter diagnostics (`test.ts`).
  - [x] Test model initialization failure and recovery (`test.ts`).

### FIX-09 — Verify model lifecycle, unloading and switching
- **Priority:** P3 — Medium
- **Status:** [~] Implemented, verification pending (automated lifecycle tests passed; actual concurrent GPU load testing pending)
- **File(s):** `src/lib/webllm.ts`, `src/App.tsx`
- **Finding:** Model memory requirements and lifecycle behaviour need real-device validation.
- **Required change:**
  1. Verify previous model unloading before another model loads.
  2. Verify failure cleanup and concurrency guard (`isLoadingModelRef`).
  3. Verify repeated load/unload and model switching.
  4. Make only changes supported by reproducible findings.
- **Acceptance criteria:**
  - Repeated model switching does not leave stale runtime state.
  - Failed loads recover cleanly where feasible.
  - No arbitrary model-catalogue changes are introduced.
- **Verification:**
  - [x] Load a model, unload it, switch to another model, and recover after failure (automated mock runtime in `test.ts`).
  - [ ] Repeat the load/unload/switch sequence under actual concurrent GPU load on device.

---

## Phase 5 — Android scan memory/performance validation

### FIX-10 — Stress-test native folder scanning
- **Priority:** P3 — Medium
- **Status:** [~] Implemented, verification pending (payload cap & serialization bounds tested; Android device profiling pending)
- **File:** `android-src/src/ai/kitta/mobile/MainActivity.java`
- **Finding:** Native scanning creates payloads that may consume significant memory, particularly when binary files are Base64 encoded and large collections are delivered to the WebView.
- **Required change:**
  1. Enforce safe payload budget (`MAX_KNOWLEDGE_PAYLOAD_BYTES = 24 MB`) and report `payloadLimitReached` / `skippedByPayloadCap`.
  2. Measure serialization bounds under synthetic small, 200-file, and large-binary folder scenarios.
  3. Record real-device Android memory observations when validated on hardware.
  4. Only if needed, implement batch delivery as a separate, reviewed change.
- **Acceptance criteria:**
  - Current scan limits and memory behaviour are documented from tests.
  - No batching architecture is introduced without evidence of need.
- **Verification:**
  - [x] Test small, 200-file, and large-binary payload cap scenarios (`test.ts`).
  - [ ] Record performance/memory observations on a physical Android device.
  - [ ] Confirm on Android whether batching is warranted.

---

## 6. Overall verification checklist

### Source changes
- [x] FIX-01 — Storage failures surfaced
- [x] FIX-02 — KB indexing waits for persistence
- [x] FIX-03 — Workspace sync waits for persistence
- [x] FIX-04 — Android Knowledge folder persistence/restoration
- [x] FIX-05 — Android scan completeness reporting
- [x] FIX-06 — Browser scan completeness reporting
- [x] FIX-07 — Cancellation/progress accuracy
- [x] FIX-08 — WebGPU/model-load diagnostics
- [x] FIX-09 — Model lifecycle validation & concurrency guard
- [x] FIX-10 — Folder scan payload cap & synthetic stress tests

### Additional 25-Item Audit Hardening & UX Fixes Completed
- [x] **Critical (`C1–C7`):** `tsconfig.json` includes `"node"` (`C1`); `package.json` uses `"start": "NODE_ENV=production tsx server.ts"` (`C2`); `App.tsx` guards IndexedDB hydration with `sessionsLoadedRef` (`C3`); `MainActivity.java` returns HTTP 404 JSON for `/api/*` and `webllm.ts` detects native bridge (`C4`); `MainActivity.java` uses `ConcurrentHashMap` for `relativePathToUri` (`C5`); `App.tsx` handles file import/create cleanly in `fs-handle` mode (`C6`); `App.tsx` tracks `savedToDisk` with vault fallback and user notice (`C7`).
- [x] **High (`H1–H9`):** `ChatView.tsx` & `MarkdownMessage.tsx` sanitize all URLs via `sanitizeHttpUrl` (`H1`); `SetupView.tsx` clamps via `sanitizeGenSettings` (`H2`); `App.tsx` guards model loads with `isLoadingModelRef` and reconciles `activeModelId` (`H3`); `App.tsx` removes empty assistant placeholder bubbles on error (`H4`); `App.tsx` `handleDeleteSession` keeps state updaters pure (`H5`); `FilesView.tsx` syncs `selectedPath`/`draftContent` on updates (`H6`); `storage.ts` caches an IndexedDB singleton and wraps `localStorage` in `safeStorageGet`/`safeStorageSet` (`H7`); `liteparse.ts` safely awaits `DecompressionStream`, guards `fromCodePoint`, parses DOCX headers/footers, sorts XLSX sheets numerically, and decodes HTML entities (`H8`); `server.ts` skips duplicate public-web fallback and returns 404 JSON on unknown `/api/*` routes (`H9`).
- [x] **Medium (`M1–M6`):** `MainActivity.java` separates `.json` vs `.webmanifest`, passes `null` encoding for binary assets, sets `no-cache` for HTML/SW/manifest, adds `X-Content-Type-Options: nosniff` + scoped CORS, and enforces 24 MB queue-and-pull IPC (`M1`); `tools.ts` fixes right-associative `^` and unary minus precedence (`M2`); `MarkdownMessage.tsx` handles CRLF, `c++`/`c#`, and streaming unclosed fences (`M3`); `SetupView.tsx` catches sanity test errors and `webllm.ts` checks Indic Unicode output (`M4`); `App.tsx` prunes deleted file chunks from Knowledge Base (`M5`); `ChatView.tsx` disables History drawer session mutations mid-generation (`M6`).
- [x] **Low (`L1–L3`):** Removed `copy-unbundled-src-assets` and stripped `assets/aistudio` uploads from `dist/` and APK (`L1`, APK reduced to 1.9 MB); hardened `scripts/build-apk.sh` with `dist/index.html` check, `javac` check, `classes*.dex`, persistent configurable keystore, and forward-slash ZIP path check (`L2`); removed unused `@google/genai` and `motion` (`L3`).
- [x] **App Closing Confirmation:** Added native Android `AlertDialog` confirmation in `MainActivity.onBackPressed()` and browser/PWA `beforeunload` confirmation guard in `src/App.tsx`.

### Build and regression verification
- [x] Run existing test suite (`npm test`)
- [x] Add targeted tests for repaired behaviour where feasible
- [x] Build the web/application package (`npm run build`)
- [x] Build Android APK (`bash scripts/build-apk.sh`)
- [x] Verify APK artifact exists, passes `apksigner verify`, and uses forward-slash paths (`assets/www/index.html`)
- [ ] Test Knowledge Base persistence after app restart on physical device (**Android device validation: Pending**)
- [ ] Test Android Knowledge folder restoration on physical device (**Android device validation: Pending**)
- [ ] Test Workspace functionality on physical device (**Android device validation: Pending**)
- [ ] Test model load/inference and concurrent switching on physical WebGPU device (**Actual concurrent GPU load testing: Pending**)
- [x] Test automated failure paths and recovery (`test.ts`)
- [x] Record actual test results without claiming untested items

---

## 7. Change log

| Fix ID | Change summary | Files changed | Tests | Status |
|---|---|---|---|---|
| FIX-01 | Propagated IndexedDB transaction/abort errors via `throwOnError` on `saveKnowledgeChunks`; added IDB singleton + `safeStorageGet`/`safeStorageSet` | `src/lib/storage.ts` | `test.ts` (FIX-01 quota-abort & tx-error tests) | Completed and verified |
| FIX-02 | Awaited `persistKnowledgeChunks` before reporting indexing completion; surfaced storage errors in status banner | `src/App.tsx`, `src/components/KnowledgeView.tsx` | `test.ts` (FIX-02 assertions) | Implemented, device restart verification pending |
| FIX-03 | Awaited `persistKnowledgeChunks` in Workspace-to-Knowledge sync before reporting success | `src/App.tsx` | `test.ts` (FIX-03 assertions) | Implemented, device restart verification pending |
| FIX-04 | Added separate `KEY_KNOWLEDGE_TREE_URI` preference, independent restore, and FIFO `pendingFolderQueue` | `android-src/src/ai/kitta/mobile/MainActivity.java`, `src/App.tsx`, `src/hooks/usePWAInstall.ts` | `test.ts` (FIX-04 assertions), `javac` + APK build | Implemented, Android device validation pending |
| FIX-05 | Added `discoveredFiles`, `processedFiles`, `skippedFiles`, `fileLimitReached`, `depthLimitReached`, `payloadLimitReached` reporting | `android-src/src/ai/kitta/mobile/MainActivity.java`, `src/App.tsx`, `src/types.ts` | `test.ts` (FIX-05 assertions), APK build | Implemented, Android device validation pending |
| FIX-06 | Added browser folder scan limit/truncation reporting consistent with Android | `src/App.tsx` | `test.ts` (FIX-06 assertions) | Implemented, manual large-folder browser test pending |
| FIX-07 | Tracked actual `processed` count on cancellation and distinguished `complete`/`partial`/`cancelled`/`error` states | `src/App.tsx`, `src/components/KnowledgeView.tsx`, `src/types.ts` | `test.ts` (FIX-07 assertions) | Implemented, manual mid-flight cancellation check pending |
| FIX-08 | Added `checkWebGpuReadiness` and stage-aware `classifyModelLoadError` diagnostics | `src/lib/webllm.ts` | `test.ts` (FIX-08 unit tests) | Implemented, physical WebGPU device test pending |
| FIX-09 | Verified unload-before-switch, failure cleanup, React state reconciliation, and added `isLoadingModelRef` concurrency guard | `src/lib/webllm.ts`, `src/App.tsx` | `test.ts` (FIX-09 mock lifecycle tests) | Implemented, actual concurrent GPU load testing pending |
| FIX-10 | Added 24 MB `MAX_KNOWLEDGE_PAYLOAD_BYTES` cap, `skippedByPayloadCap` reporting, and synthetic serialization bounds tests | `android-src/src/ai/kitta/mobile/MainActivity.java`, `test.ts` | `test.ts` (FIX-10 payload bounds test) | Implemented, Android device memory profiling pending |

---

## Working rule

**Fix and verify one FIX ID at a time.** After each item, record the files changed, test performed, result and any remaining limitation. Do not mark real-device or real-GPU checks complete until executed on hardware.
