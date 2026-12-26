# paperjam (formerly redacted) — Phase 2 Spec: Browser-native PDF Toolkit

Status: Draft
Repo: https://github.com/crankyDino/redacted → to be renamed `crankyDino/paperjam` (§10 step 0)
Date: 2026-11-28

## 0. Pre-build checks (do after step 0, before step 1 of §10)

| # | Check | How | Decides |
|---|---|---|---|
| C1 | mupdf.js image downsampling | Pin the mupdf.js version. Search its typings (`.d.ts`) for an image rewrite/downsample method on `PDFDocument`. Run a spike: compress an image-heavy fixture, compare size and DPI before and after | §6.2: native MuPDF path or `OffscreenCanvas` fallback |
| C2 | CSP vs built output | Build `dist/index.html`. List every inline `<script>`/`<style>`. Generate SHA-256 hashes into the CSP meta. Open from `file://` and confirm zero CSP violations in the console | §4.2 final directives |
| C3 | Svelte CSS emission | Set `compilerOptions.css = 'external'`. Build, then confirm no `<style>` tags are injected at runtime (DevTools → Elements, or Playwright assert) | Whether `style-src` can drop `'unsafe-inline'` |
| C4 | WASM under CSP | Confirm MuPDF initialises with only `'wasm-unsafe-eval'`, with no `'unsafe-eval'` | §4.2 `script-src` |
| C5 | Worker from `file://` | Confirm the inlined worker (blob URL) starts from `file://` in Chrome, Firefox and Safari | §5 worker strategy |

C1–C5 become automated Playwright/CI checks once confirmed.

## 1. Goal

Extend `redacted` from a single-purpose redaction tool into an offline, browser-first PDF toolkit:

| Operation | Notes |
|---|---|
| Redact | True redaction (content removed), text stays searchable. Existing feature. |
| Compress | Structural + image downsampling |
| Encrypt / Decrypt | AES-256 |
| Rasterise | Pages → images (existing "Flatten to images"), optional OCR later |
| Merge / Split | Page-level, with reorder |

All processing runs **in the browser**. Everything that isn't browser-native (Go server heavy lane, self-hosting, server logs/env, Ghostscript, OCR) is **Phase 3**, see `SPEC-PHASE3.md`. Phase 2 must not block it: keep the `Engine` contract and `router.ts`.

## 2. Non-goals (Phase 2)

- No server, no uploads, no network calls.
- No OCR, Ghostscript or other native tools (Phase 3).
- No self-hosting guide or server config (Phase 3). The existing hosting guide stays as-is until then.
- No editing of page content beyond redaction.
- No digital signatures.

## 3. Principles

1. **Files never leave the device.** CSP keeps `connect-src 'none'` in the offline build.
2. **One engine.** MuPDF WASM does all PDF parsing, rendering, redaction and saving. No pdf-lib or PDF.js.
3. **Engine is framework-free.** It runs in a Web Worker and has no DOM or Svelte imports.
4. **Verify every output.** Each operation returns a report, and failed checks block the download unless the user confirms. This extends the current behaviour.
5. **Single-file distribution.** `dist/index.html` works from `file://`, and `SHA256SUMS` is published.

## 4. Stack

| Layer | Choice | Notes |
|---|---|---|
| Language | TypeScript (strict) | |
| PDF engine | MuPDF WASM (mupdf.js) | AGPL-3.0, already in use |
| UI | Svelte 5 (runes) | Plain Svelte, **no SvelteKit** |
| Styling | Tailwind CSS v4 | `@tailwindcss/vite`, CSS-first config (`@theme`) |
| Build | Vite + `vite-plugin-singlefile` | Replaces `build.ts`. Inlines JS, CSS and WASM into one HTML file |
| Package manager / runner | Bun | Keep for install/scripts; Vite does the bundling |
| Unit tests | Vitest | Engine ops tested in Node against fixtures |
| E2E tests | Playwright | Runs against the built `dist/index.html` from `file://` |
| Output checks | poppler `pdftotext`, `qpdf --check`, `qpdf --show-encryption` | CI only |

### 4.1 Why these choices
- **Pure TS was rejected.** True redaction needs content-stream parsing, glyph mapping and image pixel removal, which means reimplementing a PDF engine.
- **Svelte:** the UI becomes stateful (pipeline, thumbnails, reorder, per-op settings). Svelte compiles to plain JS with a small runtime and needs no `eval`, so it works under the strict CSP.
- **Tailwind:** it compiles to a static CSS file at build time, with no runtime and no CSP impact. Its utility classes keep component styles local without CSS-in-JS.
- **Vite over Bun's bundler:** it's the better-trodden path for Svelte, Tailwind and single-file output.

### 4.2 CSP-related build rules
- Svelte: set `compilerOptions.css = 'external'` so component CSS is emitted to the stylesheet, not injected at runtime. Then `style-src` can stay without `'unsafe-inline'` once the build inlines the stylesheet. If single-file inlining needs it, use a hash-based `style-src`. **Never use `'unsafe-eval'`.**
- WASM: requires `script-src 'wasm-unsafe-eval'`. This is the only relaxation.
- Target CSP (offline build):
  ```
  default-src 'none';
  script-src 'self' 'wasm-unsafe-eval' <hashes>;
  style-src 'self' <hashes>;
  img-src 'self' blob: data:;
  worker-src 'self' blob:;
  connect-src 'none';
  ```
  Verify the final directives against the built output. Inlined scripts/styles need hashes, and the build should generate them.

## 5. Architecture

```
┌─────────────── Main thread ───────────────┐      ┌────── Web Worker ──────┐
│ Svelte UI (Tailwind)                       │      │ MuPDF WASM             │
│  ├─ FileTray      (load, list docs)        │      │ src/engine/            │
│  ├─ PageGrid      (thumbnails, reorder)    │ RPC  │  ├─ core.ts (open/save)│
│  ├─ RedactCanvas  (draw boxes)             │◄────►│  ├─ ops/redact.ts      │
│  ├─ Pipeline      (ordered op list)        │ msgs │  ├─ ops/compress.ts    │
│  ├─ OpSettings    (per-op forms)           │      │  ├─ ops/crypt.ts       │
│  └─ ReportPanel   (verification results)   │      │  ├─ ops/rasterise.ts   │
│                                            │      │  ├─ ops/pages.ts       │
│ src/router.ts  → decides where an op runs  │      │  └─ verify/*.ts        │
│                  (Phase 2: always "local")      │      └────────────────────────┘
└────────────────────────────────────────────┘
```

### 5.1 Directory layout
```
src/
  app/                  Svelte components + state
    App.svelte
    components/…
    state/*.svelte.ts   runes-based state
  engine/               framework-free, worker-side
    core.ts
    ops/{redact,compress,crypt,rasterise,pages}.ts
    verify/*.ts
    worker.ts           message handler
  router.ts             op routing (local now, remote later)
  rpc.ts                typed worker client
  contracts.ts          shared types
  app.css               Tailwind entry (@import "tailwindcss"; @theme {…})
  main.ts
index.html
test/
  fixtures/             generated PDFs (existing)
  engine/*.test.ts      Vitest
  e2e/*.spec.ts         Playwright
vite.config.ts
```

### 5.2 Operation contract
All ops share one contract on every runtime (worker now, server later).

```ts
// src/contracts.ts
export type DocId = string;

export type OpName = 'redact' | 'compress' | 'encrypt' | 'decrypt'
                   | 'rasterise' | 'merge' | 'split';

export interface OpRequest<O = unknown> {
  op: OpName;
  inputs: DocId[];          // bytes live in the worker, UI holds IDs only
  options: O;
}

export interface Check { id: string; label: string; pass: boolean; detail?: string }

export interface OpResult {
  outputs: DocId[];         // split yields many; others yield one
  report: { checks: Check[]; stats: Record<string, number | string> };
}

export interface Engine {
  run<O>(req: OpRequest<O>, onProgress?: (p: number) => void): Promise<OpResult>;
}
```

- `router.ts` exposes `Engine`. In Phase 2 it always delegates to the worker client.
- Bytes are moved with **transferable `ArrayBuffer`s**, never copied, and never held in Svelte state.
- The UI receives thumbnails as `ImageBitmap` or blob URLs.

### 5.3 Pipeline
Users chain ops. The engine enforces this order and reorders or rejects invalid chains:

```
decrypt → merge/split → redact → rasterise → compress → encrypt
```

- `encrypt` is always last.
- `rasterise` after `redact` is allowed (belt-and-braces mode).
- `rasterise` is terminal: `planPipeline` rejects any chain that also has an op ranked after it (`compress`, `scrub`, `encrypt`), via the same `CONFLICTS` list as every other invalid chain. See §6.4.
- Intermediate docs stay in the worker. Only the final output is offered for download.

## 6. Operations

API names below are indicative. **Verify them against the pinned mupdf.js version.**

### 6.1 Redact (existing, refactor only)
- Move the existing logic into `ops/redact.ts`, unchanged in behaviour.
- Keep: sanitisation (metadata, bookmarks, attachments, JS, forms, links, revisions), leak warning for redacted text found outside boxes, post-export checks.

### 6.2 Compress
- Options: `preset: 'lossless' | 'balanced' | 'small'`, `maxImageDpi?`, `jpegQuality?`.
- Lossless: save with garbage collection plus stream/font/image compression (`garbage`, `compress`, `compress-fonts`, `compress-images`, `clean`).
- Balanced/small: also downsample images. Use MuPDF's image-rewrite API if the pinned version exposes it. If it doesn't, fall back to TS: extract each image, re-encode it via `OffscreenCanvas`, and replace it.
- Checks: page count unchanged, text extractable on the same pages, size before and after reported.

### 6.3 Encrypt / Decrypt
- Encrypt options: `userPassword?`, `ownerPassword` (required), `permissions` (print, copy, modify, annotate). Always AES-256. No RC4 or AES-128.
- Decrypt: `authenticatePassword()`, then save without encryption.
- Passwords live only in the worker for the duration of the op, are not put in Svelte state after submit, and are cleared from form fields.
- Checks: reopen without a password and expect it to fail (encrypt) or succeed (decrypt). Reopen with the password and check the page count.

### 6.4 Rasterise
"Rasterise" means two related things. Keep them apart:

**(a) The engine op `rasterise`** (`src/engine/ops/rasterise.ts`, `engine.run({ op: "rasterise" })`). Its output is a **PDF of images**.
- Options: `dpi` (default 150), `format: 'png' | 'jpeg'` (default jpeg), `jpegQuality` (default 0.85), `pages?`.
- Renders each selected page to a pixmap at `dpi / 72` pixels per point and builds a new PDF from the images. Other pages are copied as they are.
- Returns PDF `DocId`s like every other op, so any direct engine or `runPipeline` caller (and the planned Phase 3 server) can still use it. `rasterisePages()` from the same file is what Redact's **Flatten to images** mode (§6.1) runs. That mode's output stays one PDF and is unchanged.
- Output is **not searchable**. Checks: page count, no extractable text (confirms the flatten worked).

**(b) The user-facing "Rasterise" step in PDF mode** (the app's Operations list). Its output is **image files**, not a PDF.
- `runJob` (`src/app/actions.svelte.ts`) takes the step out of the engine chain. The steps before it run as usual. The job result becomes `kind: "images"` with `rasteriseImageOptions(settings)` (`src/pipeline.ts`): `{ format, quality: jpegQuality, scale: dpi / 72 }`.
- `download()` turns each final PDF into one file per page with `engine.exportImages()` (the same path Image mode's "Save as" uses, SPEC-IMAGES §5.6). One file downloads as `<name>-<suffix>.png|.jpg`. Several download as one zip, with pages named `-p<N>` and a split's parts named `-part-<N>`. `exportImages` re-reads every file and checks its format, size and that it has no metadata.
- **Terminal:** nothing can follow it (see §5.3). The UI shows the `planPipeline` reason and disables Run.
- "Keep working on the output" opens the images in Image mode.
- The UI must say the output is images and isn't searchable.

### 6.5 Merge / Split
- Merge: N inputs plus a page order taken from the PageGrid (reorder, delete, rotate). Use graft/insert pages into a new doc.
- Split: by ranges (`1-3,5,7-`), every N pages, or one file per page. Multiple outputs are downloaded as a zip. The zip is generated in TS, with no network.
- Checks: output page counts sum to the expected total, text sample per page matches the source.

## 7. UI (Svelte + Tailwind)

### 7.1 Screens / components
| Component | Purpose |
|---|---|
| `FileTray` | Drag-drop/open files, list loaded docs, remove |
| `PageGrid` | Thumbnails (lazy, virtualised), drag reorder, select, rotate, delete |
| `RedactCanvas` | Existing box-drawing, ported to Svelte. Keep touch draw/scroll toggle |
| `Pipeline` | Add, remove and reorder ops. Shows enforced order and invalid chains |
| `OpSettings` | Per-op form, generated from the op's options type |
| `ReportPanel` | Checks with pass/fail, stats, blocking-confirm on failures |
| `DownloadBar` | Final output(s), filename, SHA-256 of output |
| `Toaster` | Friendly error, warning and success toasts with fix hints + actions (§8.3) |
| `LogsPanel` | View, filter, copy, download and clear logs (§8.4) |
| `Settings` | Logging on/off, verbose, max entries (§8.4) |

### 7.2 State (runes)
- `docs.svelte.ts`: `$state` list of `{ id, name, pages, thumbs }`, with no bytes.
- `pipeline.svelte.ts`: ordered ops plus options, and `$derived` validity.
- `job.svelte.ts`: progress, current op, result report.

### 7.3 Tailwind
- v4, CSS-first. Tokens go in `@theme` in `app.css`: colours, radius, spacing, plus a high-contrast redaction-box colour.
- Dark mode via the `prefers-color-scheme` variant.
- No runtime class generation. All classes must be statically present in the source.

### 7.4 Accessibility
- All ops usable by keyboard (PageGrid reorder with arrow keys plus a modifier).
- Report status is not colour-only: icon plus text.

## 8. Error handling & logging

### 8.1 Error model
Every failure becomes a typed `AppError`. No raw exceptions reach the UI.

```ts
// src/contracts.ts
export type Severity = 'info' | 'warn' | 'error' | 'fatal';

export interface AppError {
  code: ErrorCode;            // stable, e.g. 'E_PASSWORD_WRONG'
  severity: Severity;
  title: string;              // short, user-facing
  hint: string;               // what the user can do to fix it
  actions?: ErrorAction[];    // e.g. 'retry' | 'enter-password' | 'open-logs' | 'reload'
  op?: OpName;
  cause?: SerializedCause;    // name/message/stack, only logged in verbose mode
}
```

- The engine throws `EngineError(code, ctx)`. `worker.ts` serialises it over RPC, and `rpc.ts` rebuilds it as an `AppError`.
- Global capture:
  - `window.onerror`
  - `unhandledrejection`
  - worker `error`/`messageerror` events
  - CSP `securitypolicyviolation` events

  Anything uncaught maps to `E_UNEXPECTED`.
- **Worker crash recovery:** detect it, restart the worker, show a toast, and keep the UI state. Loaded docs must be re-opened, and the toast says so.

### 8.2 Error catalogue (initial)
| Code | Toast title | Hint (self-fix) | Actions |
|---|---|---|---|
| `E_NOT_PDF` | That file isn't a PDF | Check the file type, or export it to PDF first | – |
| `E_PDF_CORRUPT` | This PDF is damaged | Try re-saving it from the original app, or "Print to PDF" | open-logs |
| `E_PASSWORD_REQUIRED` | This PDF is password-protected | Enter the password to continue | enter-password |
| `E_PASSWORD_WRONG` | Wrong password | Check caps lock and try again | enter-password |
| `E_PERMISSION_DENIED` | The file's owner blocked editing | Decrypt it with the owner password first | enter-password |
| `E_OUT_OF_MEMORY` | File too large for this browser | Split it into smaller parts, close other tabs, or use a desktop browser | retry |
| `E_WASM_INIT` | The PDF engine couldn't start | Update your browser. WebAssembly must be enabled | reload |
| `E_WORKER_CRASH` | The engine stopped unexpectedly | Your files are safe on your device. Re-open them and retry | retry, open-logs |
| `E_VERIFY_FAILED` | Output didn't pass safety checks | Review the report before downloading. Try "Flatten to images" for redaction | open-report |
| `E_REDACT_LEAK` | Redacted text still appears elsewhere | Add boxes over the highlighted matches | show-matches |
| `E_NO_SELECTION` | Nothing selected | Select pages or draw a box first | – |
| `E_DOWNSAMPLE_UNSUPPORTED` | Image compression limited | Lossless compression was applied instead | – |
| `E_UNEXPECTED` | Something went wrong | Retry. If it repeats, download the logs and open an issue | retry, open-logs |

Every user-visible error has a catalogue entry. CI fails if an `ErrorCode` lacks a title or hint.

### 8.3 Toasts
- Svelte `Toaster` component, using Tailwind styling.
- `aria-live="polite"` for warnings and `"assertive"` for errors.
- Colour is never the only signal: each toast has an icon plus text.
- Every toast auto-dismisses, on a timer by kind: success and info 8 s, warning 45 s, error 80 s. The ✕ button dismisses any of them sooner.
- **Show matches** (`E_REDACT_LEAK`): the verifier records the page and rect of every leftover occurrence of redacted text. Clicking the action switches to that file, scrolls to the first affected page, and draws an amber dashed box over each spot in the canvas, so the user can see exactly what to box next. Drawing a real redaction box on a highlighted page clears that page's highlight. Only set when the run touched a single file (not merge or an Image-mode batch), since there's then no one file to point at.
- **Retry**: the callback is only ever the one passed to the error that produced the visible toast. A toast shown with no retry callback clears any earlier one, so an unrelated stale action can never fire.
- Shape: **title**, one-line **hint**, **action buttons**, plus a "Details" button that shows the error code and copies a diagnostic line.
- Fatal errors (e.g. `E_WASM_INIT`) use a blocking dialog instead of a toast.
- Plain language: no stack traces or jargon in toasts. Always say whether the user's files are safe.

### 8.4 Logging
**Format:** plaintext, structured, one line per entry (logfmt):
```
2026-11-28T10:15:02.123Z level=error code=E_PASSWORD_WRONG op=decrypt doc=d3 pages=12 size_kb=840 ms=31 msg="authentication failed"
2026-11-28T10:15:05.410Z level=event evt=op.done op=compress doc=d3 in_kb=840 out_kb=512 ms=1204
2026-11-28T10:15:05.411Z level=warn code=E_DOWNSAMPLE_UNSUPPORTED op=compress doc=d3 msg="fell back to lossless"
```

**Levels:** `event` (lifecycle: app start, file loaded, op start/done, download), `warn`, `error`, `debug` (verbose only).

**Modes (Settings → Logging):**
| Setting | Default | Effect |
|---|---|---|
| Logging | **On** | Off = nothing recorded (errors still show as toasts) |
| Verbose | **Off** | On = adds `debug` entries + full stack traces (`stack="…"`, escaped on one line) |
| Max entries | 2000 | In-memory ring buffer size. Download as `.log` from the Logs panel |

**No sensitive data.** The logger takes only an **allowlisted field set**. Arbitrary objects can't be logged.
- Allowed: `level, code, evt, op, doc` (random ID), `pages, size_kb, in_kb, out_kb, ms, dpi, preset, boxes` (count only), `check, pass, browser, app_version, engine_version, msg` (from a fixed template).
- Never logged: file names, file contents, extracted text, passwords, box coordinates, metadata values, full paths, or raw MuPDF error strings in simple mode. Raw strings appear in verbose mode only, after scrubbing (see below).
- **Scrubber:** before writing, it rejects or masks non-allowlisted keys, and in verbose mode strips anything that looks like a path or filename from stack/msg strings.
- **Unit test:** a fixture whose filename, text and password are canary strings. After running every op, assert the log contains none of them.

**UI:** a Logs panel to view and filter by level, plus "Copy", "Download `.log`" and "Clear" buttons.

Settings persist in `localStorage` (settings only, never logs). Logs are cleared when the tab closes.

### 8.5 Log files
Phase 2 writes no log files. Logs live in memory and are exported with "Download `.log`". Server-side log files and their env config are in Phase 3 (`SPEC-PHASE3.md`).

## 9. Testing

| Level | Tool | Scope |
|---|---|---|
| Engine unit | Vitest (Node, MuPDF WASM) | Each op on generated fixtures, plus its verify checks |
| Output validation | `pdftotext`, `qpdf --check`, `qpdf --show-encryption` | CI step on every op's output |
| E2E | Playwright | Built `dist/index.html` via `file://`: load, run each op, download, assert |
| Security | Playwright | Assert zero network requests during a full session. Assert the CSP header/meta is present |
| Errors | Vitest + Playwright | Each `ErrorCode` has a title and hint. Trigger each error (wrong password, corrupt file, forced OOM, killed worker) and assert the toast text + actions |
| Log privacy | Vitest | Canary filename/text/password never appear in logs, in simple or verbose mode |
| Log format | Vitest | Every line parses as logfmt. Levels respect the toggle. Stack traces only when verbose |

Required fixtures (generated): text-only, mixed text/vector/images, scanned (image-only), multi-page large (~200 pages), already-encrypted, forms + JS + attachments.

## 10. Migration plan (Phase 2 roadmap)

0. **Rename to `paperjam` (app + repo):**
   - Repo: GitHub → Settings → rename `crankyDino/redacted` to `crankyDino/paperjam`. GitHub redirects the old URL, but don't create a new repo named `redacted` later or the redirect breaks.
   - Local clones: `git remote set-url origin https://github.com/crankyDino/paperjam.git`
   - App: `package.json` `name`, `<title>`, UI header/branding, README title and badges, `NOTICE`.
   - Hosting guide: nginx site name, systemd unit name, install paths (`/opt/redacted` → `/opt/paperjam`), `SHA256SUMS` filenames.
   - CI: workflow names, artifact names, any hard-coded repo URLs.
   - Grep for leftovers: `git grep -i redacted`. Keep "redact" as the operation name; rename only the product name.
1. **Build:** add Vite, Svelte, Tailwind and `vite-plugin-singlefile`. Reproduce the current app output and CSP. Retire `build.ts`.
2. **Engine split:** move `engine.ts` into `engine/core.ts` + `ops/redact.ts`. Add `worker.ts`, `rpc.ts`, `router.ts`, `contracts.ts`. Existing tests pass.
3. **Errors & logging foundation:** `AppError`, error catalogue, global capture, worker crash recovery, logfmt logger with allowlist + scrubber, settings (on/off, verbose), Logs panel. This comes before the feature ops, so every op uses it from day one.
4. **UI port:** rewrite `app.ts` as Svelte components with the redaction feature at parity. Add the Toaster. Playwright parity test.
5. **Merge/split + PageGrid**
6. **Encrypt/decrypt**
7. **Compress:** lossless first, then downsampling.
8. **Pipeline UI:** chain ops.
9. **Docs:** README feature table, CSP notes, error code reference, logging/privacy notes, licence notices for new deps.

Each step is a separate PR with green CI.

## 11. Licensing

- The project stays **AGPL-3.0-or-later** (MuPDF).
- Svelte (MIT) and Tailwind (MIT) are compatible. Add them to `NOTICE`.
- Keep `LICENSE-MIT-original` for the original Offline PDF Redactor UI code until the Svelte rewrite fully replaces it. Then decide whether the notice is still needed (keep it if any derived code or assets remain).

## 12. Open questions

### 12.1 Known issues (flag for the next dev cycle)

- **`E_PERMISSION_DENIED` is correct but confusing.** `decrypt` (§6.3/`src/engine/ops/crypt.ts`) rightly refuses to strip protection with anything less than the owner password — a user password that only grants viewing must never be treated as consent to remove the owner's restrictions. The hint text, "Decrypt it with the owner password first", is circular when the user is already in the decrypt flow and doesn't say *why* their working password was rejected. Rewrite it to explain the user/owner password distinction, e.g. "This password only lets you view the file. Removing the lock needs the separate owner (permissions) password." Also fix §8.2's catalogue row and `src/errors.ts` to match.
- **README oversells the feature.** "Remove a password you know" (README operations table) implies any password that opens the file will remove its protection. In practice only the owner password can. Reword to "Remove a password you know — the owner password removes any lock; a view-only password can't remove edit restrictions it doesn't grant."

- Does the pinned mupdf.js version expose image rewrite/downsample? This decides the §6.2 fallback.
- Size threshold for warning or blocking large files in-browser, especially on mobile.
- Zip library for split output: hand-rolled store-only zip vs a small MIT lib.
- Should the redaction "Flatten to images" mode become the generic `rasterise` op, or stay a redact option that calls it?
