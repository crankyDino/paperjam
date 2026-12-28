# paperjam: Phase 2 TDD implementation plan

Status: Draft
Spec: [SPEC.md](SPEC.md) (Phase 2). Phase 3: [SPEC-PHASE3.md](SPEC-PHASE3.md)
Date: 2026-11-28

## 0. Starting point

What already exists and is reused:
- `src/engine.ts`: `RedactionSession` (open/bake, `textInside`, `applyRedactions`, `exportTrue`, `exportFlatten`), `sanitize()`, `verify()`. These become `engine/core.ts`, `ops/redact.ts`, `ops/rasterise.ts` (generalising `exportFlatten`) and `verify/*.ts`.
- `test/engine.test.ts`: 14 behaviour tests checked by three independent oracles: MuPDF text, raw decompressed bytes and poppler `pdftotext`. They form the safety net for step 2 and get ported one at a time onto the `Engine.run` seam.
- `test/fixtures.ts`: `SECRET`, `fixtures` (plain, rotated, cropboxOffset, formXObject, multiPage, hiddenData, incremental, image, hiddenLayer, encrypted, repeated), `boxesFor`, `mupdfText`, `rawDecompressed`. These are reused. `Bun.which`/`Bun.spawnSync` get swapped for `node:child_process` when moving to Vitest.

## 1. How to use this plan
- Each bullet under a step is **one red→green cycle**: write one failing test at the named seam, then the least code that makes it pass. Cycles are listed in tracer-bullet order. Revise the rest of a step's list after each cycle; don't write tests ahead.
- Refactoring happens in review (`/code-review`), not inside the loop.
- Expected values come from **independent oracles**, never from re-running the code under test: `pdftotext`, `qpdf --check`, `qpdf --show-encryption`, `unzip -l/-t`, known literals (fixture page counts and strings, CRC-32 check value `crc32("123456789") = 0xCBF43926`), and canary strings.
- Shared test helpers (written in the cycle that first needs them): `engineUnderTest()` builds a router over the in-process engine, and `assertValidPdf(bytes)` runs `qpdf --check` and is called on every op output (SPEC §9 output validation). Plus `popplerText(bytes)` and `qpdfEncryption(bytes)`.

## 2. Seams

| # | Seam | Entry point under test | Catches | Misses |
|---|---|---|---|---|
| S1 | Engine.run | `createRouter({ local: createLocalEngine() })` → `load`, `run`, `read`, `release`, `render` | Op behaviour, verify reports, `EngineError` codes, log privacy | Worker transport, browser APIs |
| S2 | RPC boundary | `serveEngine(port, engine)` + `createEngineClient(workerFactory)` over `MessageChannel` | Serialisation, `EngineError`→`AppError`, transferables (buffer detached), progress events, crash restart | Real browser workers and `file://` blob workers (S4) |
| S3 | Pure modules | `planPipeline`, `parseRanges`, `zip`, `createLogger`, `CATALOGUE`/`toAppError` | Ordering rules, edge cases, logfmt and escaping, allowlist and scrubbing | Integration with the engine |
| S4 | Built app | Playwright on `file://…/dist/index.html` (Chromium, Firefox, WebKit) | CSP, zero network, WASM and worker start, UI flows, toasts, downloads, a11y keyboard paths | Fine-grained op correctness (S1 owns that) |

**Contract gap to settle in step 2:** SPEC §5.2 `Engine` has only `run`, but tests (and the UI) need to get bytes in and out by `DocId`. The plan adds `load(bytes, {password?}) → {id, pages, hasLayers}`, `read(id) → Uint8Array`, `release(id)` and `render(id, page, scale)` to `Engine`. Step 2's first cycles pin these down.

## 3. Steps and cycles (follows SPEC §10)

**Step 0: Rename.** No TDD loop. Acceptance: `git grep -i redacted` returns only the op name, history and the licence notice.

**Pre-build spikes C1–C5.** These are spikes, not TDD (use `/prototype`). Each confirmed result becomes an S4 or S1 test in the step below.

**Step 1: Vite build (S4).** Swap `bun test` for Vitest first, porting `fixtures.ts` off `Bun.*`, and keep the existing suite green.
1. dist opens from `file://` and shows the drop zone (tracer: Vite + singlefile + MuPDF init).
2. No `securitypolicyviolation` events during load (C2).
3. CSP meta equals the SPEC §4.2 target, with `<hashes>` matching the SHA-256 of each inlined script and style (C2/C3).
4. No `<style>` element added at runtime (C3).
5. `script-src` has `'wasm-unsafe-eval'` and no `'unsafe-eval'`, and MuPDF initialises (C4).
6. The engine worker answers a ping in all three browsers (C5).
7. Zero network requests through a load→redact→export session (`page.on('request')` allows only `file:`/`blob:`/`data:`).
8. `dist/SHA256SUMS` matches the built files.

**Step 2: Engine split (S1, then S2).**
1. S1 tracer: `load(plain)` → `run({op:'redact', inputs:[id], options:{boxes:{0:[box]}, mode:'true'}})` → `read(out)` has no `SECRET` (all three oracles), and `report.checks` all pass.
2. Port the existing tests one cycle at a time onto S1: rotated, cropboxOffset, formXObject, multiPage, hiddenData, incremental, image pixels, encrypted-with-password, repeated (leak warning), and the verify-catches-failure pair. Delete each `RedactionSession` test once its port is green.
3. `load(notPdf)` throws `EngineError('E_NOT_PDF')`. Truncated or garbage PDF → `E_PDF_CORRUPT`. Encrypted with no password → `E_PASSWORD_REQUIRED`. Wrong password → `E_PASSWORD_WRONG`.
4. `load(hiddenLayer).hasLayers === true`, and `false` for plain.
5. `render(id, 0, 1)` dimensions equal the page size in points (rotated and cropbox fixtures).
6. `release(id)` then `read(id)` → `E_UNEXPECTED` (unknown doc). Outputs from one run are separate ids from the inputs.
7. Interactive redaction for RedactCanvas: `run` on an already-redacted doc applies more boxes. Decide in-cycle whether "burn without export" is a separate op.
8. S2 tracer: the same redact round-trip through `createEngineClient` over `MessageChannel` gives identical bytes.
9. S2: input `ArrayBuffer` is detached after `load` (transferred, not copied).
10. S2: `EngineError('E_PASSWORD_WRONG')` thrown in the worker arrives as `AppError` with the catalogue title and hint, and `cause` stays out of the result.
11. S2: `onProgress` receives increasing values ending at 1.

**Step 3: Errors and logging (S3, S2, S1, S4).**
1. S3 catalogue: every `ErrorCode` has a non-empty title and hint, and the action names come from the allowed set (iterate the exported code list). This test is the CI gate from SPEC §8.2.
2. S3 `toAppError`: `EngineError` → catalogue entry; plain `Error`/string/undefined → `E_UNEXPECTED`.
3. S3 logger, tracer: with a fixed clock, `event({evt:'op.done', op:'compress', ms:12})` writes exactly `2026-11-28T10:15:05.410Z level=event evt=op.done op=compress ms=12`.
4. Values with spaces, quotes or newlines get quoted and escaped onto one line (literal expected strings).
5. Unknown key (`name`, `password`, `text`) → rejected or masked, never written.
6. `debug` entries are dropped unless verbose. `stack=` only appears when verbose.
7. Verbose scrubber: `/home/u/Secret.pdf` and `C:\x\y.pdf` in msg or stack get masked.
8. Logging off → zero entries. Ring buffer at max entries drops the oldest. `export()` returns the `.log` text.
9. Settings round-trip through an injected `Storage`, and logs are never written to it.
10. S2 crash: fake worker emits `error` → client rejects in-flight calls with `E_WORKER_CRASH`, starts a new worker, and the next call works. `messageerror` behaves the same way.
11. S1 privacy (grows with each op): a canary fixture (canary filename, text and password) run through every op that exists so far, with the logger in simple and then verbose mode, leaves no canary in `export()`.
12. S4: forced worker crash (test-only `?crash` hook in the e2e build, or `page.evaluate` terminating the worker) → toast showing "The engine stopped unexpectedly" with Retry and Open logs. Docs list kept, with the re-open note.
13. S4: Logs panel filters by level, and Download gives a `.log` whose every line matches the logfmt shape. Settings persist across reload.
14. S4: a CSP violation (injected test script) appears as an `E_UNEXPECTED` log entry.

**Step 4: UI port, redaction parity (S4).**
1. Tracer: drop the `plain` fixture, drag a box over `SECRET` (coordinates from `boxesFor`), Apply, Export. The downloaded file's `pdftotext` has no `SECRET` and keeps "Public intro".
2. A box can be deleted by clicking it before Apply, but not after.
3. The touch Draw/Scroll toggle changes whether a touch drag draws a box.
4. The report panel shows each check with icon and text (not colour alone).
5. Dropping a `.txt` shows the "That file isn't a PDF" toast. An encrypted fixture brings up the password prompt, and a wrong password shows the "Wrong password" toast.
6. The hidden-layer fixture shows the layers warning that suggests Flatten.
7. Toast semantics: errors stay up, and info toasts go after about 5 s (fake clock via `page.clock`). The `aria-live` value matches severity.
8. A fatal `E_WASM_INIT` (WASM disabled through the e2e hook) shows a blocking dialog, not a toast.

**Step 5: Merge, split and PageGrid.**
1. S3 `parseRanges("1-3,5,7-", 10)` → `[[0,1,2],[4],[6,7,8,9]]`. Error cases: `"0"`, `"5-3"`, `"11"`, `""`, `"a"`.
2. S3 `zip([{name, bytes}])`: `unzip -t` passes and `unzip -l` lists the names. CRC-32 matches the known check value.
3. S1 merge tracer: `multiPage` (2) + `plain` (1) → one output with 3 pages. Each page's `pdftotext` matches its source page.
4. S1 merge with page order, rotate and delete → page order, count and `/Rotate` as given. Zero pages selected → `E_NO_SELECTION`.
5. S1 split by ranges, every N, and per page → number of outputs and pages in each. The `report` sum check passes.
6. S1 the ~200-page fixture splits per page in reasonable time (with a timeout guard).
7. S4 load two files → thumbnails show → reorder with keyboard (arrow + modifier) → merge → the downloaded PDF's page order matches.
8. S4 split into 3 → one `.zip` download containing 3 PDFs.

**Step 6: Encrypt and decrypt (S1, S4).**
1. S1 encrypt tracer: `qpdf --show-encryption` reports AES-256 (R=6). Opening without a password → `E_PASSWORD_REQUIRED`. With the user password, page count matches.
2. Missing `ownerPassword` → `EngineError`. The permissions in the options show up in the qpdf output.
3. S1 decrypt: `encrypted` + `pw` → qpdf says not encrypted, text intact. Wrong pw → `E_PASSWORD_WRONG`.
4. S1 privacy: the canary password never appears in logs or in the `OpResult` report.
5. S4: after submit, the password fields are empty and the download is encrypted (qpdf).

**Step 7: Compress (S1, S4).** Needs C1 (MuPDF image rewrite, or the `OffscreenCanvas` fallback).
1. S1 lossless tracer: an uncompressed-stream fixture gets smaller, keeps its page count, and `pdftotext` per page is unchanged. `stats.in_kb` and `out_kb` are reported.
2. S1 balanced/small: on an image-heavy fixture, the effective DPI of every image is ≤ `maxImageDpi` (pixel width ÷ placed width in inches).
3. If the downsample path isn't available: falls back to lossless with an `E_DOWNSAMPLE_UNSUPPORTED` warning in the report and log.
4. S4: the before/after sizes appear in the report.

**Step 8: Pipeline (S3, S1, S4).**
1. S3 `planPipeline(['encrypt','redact','decrypt'])` → `['decrypt','redact','encrypt']`. Order follows SPEC §5.3.
2. S3 rejected chains (rules settled in-cycle): merge and split together, duplicate ops, encrypt and decrypt together → a typed error naming the conflict.
3. S1 `redact → encrypt` chain: decrypting the output shows no `SECRET`, and qpdf reports AES-256.
4. S1 only the final output ids remain afterwards. Intermediates are released (`read` → unknown doc).
5. S1 `redact → rasterise` (belt-and-braces): no text and boxes black.
6. S4: adding ops out of order shows the enforced order, and an invalid chain shows the conflict message and disables Run.

**Step 9: Docs.** No tests. Error-code reference generated from `CATALOGUE` (the S3 test keeps it complete).

## 4. Fixtures to add (generated in `test/fixtures.ts`, in the cycle that first needs each)
mixed text/vector/images · scanned (image only) · ~200 pages · uncompressed streams · image-heavy, high DPI · canary (filename, text, password) · truncated/corrupt · non-PDF bytes.

## 5. Open decisions this plan relies on (from SPEC §12 plus gaps found)
- Engine contract additions (`load`, `read`, `release`, `render`), settled in step 2 cycle 1.
- Is Flatten a redact option or the `rasterise` op? The plan assumes redact `mode:'flatten'` calls into `ops/rasterise.ts`.
- Pipeline rejection rules (step 8.2).
- Error code for a bad page range (`E_NO_SELECTION` or a new `E_BAD_RANGE`).
- Zip: hand-rolled store-only (assumed, since the CRC test covers it) or a small MIT library.
- A test-only build hook for e2e fault injection (crash, WASM off), kept out of the release dist.

## 6. CI gates
`bun run typecheck` · `vitest run` (S1–S3) · `qpdf`/`pdftotext` available in CI, so oracle tests never skip there · `bun run build` then `playwright test` (S4, 3 browsers) · each SPEC §10 step lands as its own PR with green CI.


## 7. Implementation notes (where the build departed from this plan)

- **Engine contract:** added `ping`, `load`, `read`, `info`, `render`, `release`. Encrypted files load *locked* (`needsPassword`); `decrypt` unlocks them, and returns `E_PASSWORD_WRONG` / `E_PERMISSION_DENIED`, rather than `load` doing it.
- **C1:** mupdf.js 1.28.6 has no image-rewrite API. Downsampling uses MuPDF primitives (capture device + draw device + in-place JPEG), not `OffscreenCanvas`, so it's tested in Node.
- **C5:** Chromium won't start a *module* worker from a `blob:` URL on `file://`. The worker is a classic script built separately and wrapped in an async function.
- **Pipeline rules (8.2):** rejected chains are duplicates, merge+split, redact+split and merge+redact (box page numbers belong to one file). decrypt+encrypt is allowed: it re-protects with a new password.
- **New code `E_BAD_OPTIONS`** for invalid op options (bad ranges, missing owner password, passwords containing a comma).
- **Seams:** the verifier's negative tests call `verifyRedaction` directly, since no working op can produce a bad output through S1.
- **Not done:** OOM e2e trigger, mixed/scanned fixtures, PageGrid multi-select in PDF mode (Image mode has per-image "include in download" ticks, SPEC-IMAGES §14), OpSettings generated from types (hand-written; no `maxImageDpi`/`jpegQuality` fields), thumbnails as `ImageBitmap` (raw RGBA to canvas), list virtualisation (lazy rendering only).
