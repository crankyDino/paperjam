# paperjam — Image Spec: Images in the Browser Toolkit

Status: Implemented, except §8 (steganography) and the optional WASM codecs. See §14.
Repo: https://github.com/crankyDino/paperjam
Depends on: Phase 2 (`SPEC.md`) complete. Relies on the `Engine` contract, `pipeline.ts`, the `AppError` catalogue and the verify-before-download rule.
Date: 2026-12-09

## 0. Scope

Let users work with images, not only PDFs, without breaking the offline and "redaction deletes content" promises.

In:
- Images to PDF (merge, reorder)
- Crop (images and PDF pages)
- Redact images (true pixel removal)
- Compress images, and a tighter PDF image pass
- Metadata scrubber (EXIF, GPS, XMP)
- Standalone steganography tool (stretch goal, §8)
- A PDF | Image mode toggle in the Controls panel (§6)

Out:
- Any network call. Image codecs are inlined, never fetched.
- Photo editing (filters, colour, retouching).
- Vector or RAW formats (SVG, CR2, NEF…). HEIC is a stretch goal (§9).
- Server-side image work. That belongs to Phase 3 if it ever happens.

## 1. Principles

- **Reuse the PDF engine.** One contract, one pipeline, one verifier.
- **Deleting beats hiding.** Crop and redact change pixels. They don't set a box that hides them.
- **Metadata is a leak.** Every image op strips EXIF, XMP, IPTC and embedded thumbnails unless the user opts to keep them.
- **Be honest about limits.** Steganography is not encryption. The UI says so.
- **Every output is checked** before download, with independent checks in the tests (poppler `pdfimages`, `exiftool`).

## 2. Architecture decision: images become PDFs on load

Alternatives considered:

| Option | Verdict |
|---|---|
| A. Convert each image to a one-page PDF at load. All existing ops work unchanged. | **Chosen** |
| B. Parallel `ImageEngine` with its own doc type, ops, verifier and UI. | Rejected: doubles the code, splits the pipeline |

Consequences:
- `Engine.load` keeps taking PDF bytes. A new `images.ts` loader (`src/engine/images.ts`) turns image bytes into a PDF before `load`. Input type is detected from magic bytes, never the file extension.
- Merge, split, redact, crop, compress, rasterise and encrypt then work on image-sourced docs for free.
- **Decision: the loader is the only conversion path.** Every image dropped in Image mode is converted at load time, so all Image mode ops see a PDF-backed doc. The "Merge to PDF" op does not convert. It merges the already-converted docs and applies its page-size, margin and fit options (re-laying out pages from the retained source image). Loader defaults are `fit` page size and no metadata.
- **Decision: keep the original image bytes** in the engine next to the converted PDF, so Merge to PDF can re-lay out pages (A4, Letter, margins, fit) without a second encode. They are released with the doc. **Flagged for future review** (§13): memory cost on large batches, and whether original bytes can leak past a redact or crop (they must not reach any output).
- "Image out" is a new export step (§5.6) that renders pages to PNG, JPEG or WebP. For a single-page doc it downloads one file. For many pages it downloads a zip (`zip.ts` exists).
- Cost: lossless round trips (image → PDF → same image) are not guaranteed except for JPEG and PNG pass-through (§3).

## 3. Images to PDF

New op-like loader `imagesToPdf`.

Options:
```ts
export interface ImagesToPdfOptions {
  /** "fit" = page is the image size. Default "fit". */
  pageSize?: "fit" | "a4" | "letter";
  /** Margin in points for a4/letter. Default 36. */
  margin?: number;
  /** "contain" or "cover", for a4/letter only. Default "contain". */
  fit?: "contain" | "cover";
  /** Keep EXIF in the output. Default false. */
  keepMetadata?: boolean;
}
```

Behaviour:
- JPEG: embed the original bytes unchanged (`new mupdf.Image(bytes)` + `addImage`), no re-encode. Apply the EXIF orientation by rotating the page content (`cm` matrix), not by re-encoding.
- PNG: embed as-is (alpha → SMask). WebP, GIF (first frame), BMP, AVIF where the browser decodes: decode via `createImageBitmap`, re-encode as PNG.
- Page size for "fit" = pixel size at 72 dpi unless the file declares a density.
- Reordering uses the existing PageGrid after merge. This is the **Merge to PDF** op in Image mode (§6).
- Limits: reject over `MAX_IMAGE_PIXELS` (default 100 MP) with `E_IMAGE_TOO_LARGE` before decoding.

Checks:
- Page count equals image count.
- Each page's embedded image dimensions match the source (independent: `pdfimages -list`).
- No metadata unless `keepMetadata`.

## 4. Crop

New op `crop`, ranked after merge/split and before redact. Exposed in Image mode only (§6). PDF pages are never cropped from PDF mode.

```ts
export interface CropOptions {
  /** Boxes per 0-based page index, page space. One box per page. */
  boxes: Record<number, Rect>;
  /** "true" removes content outside the box. "hide" only sets CropBox. Default "true". */
  mode?: "true" | "hide";
}
```

- `true`: render the region at the page's effective resolution and rebuild the page from it for raster pages. For vector or text pages, use MuPDF redaction on the area outside the box, then set MediaBox and CropBox to the box. Text outside must not be extractable.
- `hide`: set CropBox only. The report warns that content outside remains in the file (`E_CROP_HIDES_ONLY`, info).
- UI: generalise `RedactCanvas` with a `crop` tool. One shared box component, two modes.

Checks:
- Page bounds equal the box (within 0.5 pt).
- `true` mode: text extracted from outside the box is empty (poppler `pdftotext`).
- Page count unchanged.

## 5. Image redaction and the rest of the pipeline

### 5.1 Redaction
Falls out of the existing `redact` op on image-sourced pages. Two points to add:
- Default for image-sourced docs is `mode: "flatten"`, so the pixels really change and nothing is recoverable from the original stream.
- The verifier gains a pixel check: render the output page and check every pixel inside each box is uniform (independent oracle: a poppler `pdftoppm` render, sampled in the test).

### 5.2 Pipeline order
```
decrypt → merge/split → crop → redact → rasterise → compress → encrypt
```
Add `crop: 2`, shift the others up by one in `RANK`. New conflicts:
- `crop` + `split` (page numbers move), same reasoning as redact + split.
- `crop` + `merge`: crop first as a separate run.

### 5.3 Compression
PDF images are already covered: `compress.ts` finds placed size, downsamples to `maxImageDpi` and re-encodes as JPEG. Image-sourced docs get it for free. Gaps to fill:
- Images with transparency are skipped today (`E_DOWNSAMPLE_UNSUPPORTED`). Add handling for SMask: downsample colour and mask together.
- Bilevel images are skipped (correct: JPEG would grow them). Optionally re-encode as JBIG2/CCITT later. Out of scope here.
- Optional WASM codecs (mozjpeg, oxipng, libwebp) behind a build flag, only if the size budget (§10) allows. Measure before committing.

### 5.4 Standalone image compress (image in, image out)
New export option on the output panel: "Export as image(s)" with format and quality. Uses `rasterise` plus `pix.asJPEG/asPNG`, or `OffscreenCanvas.convertToBlob` for WebP.

### 5.5 Metadata scrubber
New op `scrub`, runs on any doc, ranked just before `encrypt`.
- PDF: Info dictionary, XMP, embedded files, thumbnails, page-level metadata. Reuses the sanitise code in `ops/redact.ts`.
- Image-sourced pages: no EXIF survives conversion unless `keepMetadata`.
- Checks: `qpdf --json` shows empty Info and no Metadata stream. `exiftool` reports no EXIF/GPS in extracted images.

### 5.6 Image export
`exportImages` reads pages as PNG/JPEG/WebP. Options: `format`, `quality`, `dpi`. Never keeps metadata.

## 6. UI: PDF mode and Image mode

Same layout and visual language as today. The Controls panel header gets a two-button segmented toggle directly under "Controls / Reset all": **PDF | Image**. Reuse `Segmented.svelte` (real radio inputs, keyboard and screen-reader friendly), the same control the job form already uses.

```
CONTROLS                    Reset all
[  PDF  |  Image  ]
FILES        (accepts the active mode's file types)
OPERATIONS   (the active mode's ops)
...settings, report, download
```

### 6.1 What each mode shows

| | PDF mode | Image mode |
|---|---|---|
| Accepts | PDF | JPEG, PNG, WebP, GIF, BMP (AVIF where supported) |
| Ops | Redact, Merge, Split, Compress, Encrypt, Decrypt, Rasterise (as today) | Redact, Crop, Merge to PDF, Compress, Scrub metadata, Export as image(s), Stego (stretch) |
| Output | PDF | PDF (Merge to PDF) or image files (everything else) |

- **All image work lives under Image mode, including merging images into a PDF.** PDF mode never lists an image op, and Image mode never lists a PDF-only one (Split, Encrypt, Decrypt, Rasterise).
- Crop is Image mode only. PDF mode has no crop. The engine op in §4 is built on the PDF engine, but only Image mode exposes it.
- The empty state, drop zone text, "Open PDF" button and dialog copy follow the mode ("No image yet.", "Open images").
- Dropping the wrong type for the active mode shows `E_UNSUPPORTED_FORMAT` with a hint to switch mode. It never auto-switches.

### 6.2 State
- `mode: "pdf" | "image"` in `state/pipeline.svelte.ts`. Persisted for the session only, not in storage, so nothing is left behind on shared machines.
- `pipeline.ops` and `settings` are per mode. Switching keeps each mode's selection, so going back doesn't lose work. "Reset all" resets only the active mode.
- Open docs are tagged with their mode. Switching shows only that mode's files. Docs in the other mode stay loaded in the engine until closed.
- A job can't mix modes. Image mode's "Merge to PDF" outputs a PDF. A "Keep working on the output" action moves that PDF to PDF mode (switches the toggle and tags the doc).

### 6.3 Components touched
- `App.svelte`: toggle in the Controls header, mode-aware empty state and file input `accept`.
- `FileTray.svelte`: `accept` and copy per mode, filtered doc list.
- `JobForm.svelte`: `ALL_OPS` and `HINTS` become per-mode lists. Image mode adds Crop, Merge to PDF, Scrub, Export cards (Merge to PDF carries the §3 options).
- `RedactCanvas.svelte`: crop tool, shared box handling.
- `ReportPanel.svelte`: new checks, plain wording for crop `hide` mode.
- Copy: project description and README change from "PDF toolkit" to "PDF and image toolkit".

## 7. Errors

Add to `src/errors.ts` and `contracts.ts` (docs are generated by `bun docs:errors`):

| Code | Toast title | Hint | Actions |
|---|---|---|---|
| `E_UNSUPPORTED_FORMAT` | That file type isn't supported | Use a PDF, JPEG, PNG, WebP, GIF or BMP file | – |
| `E_IMAGE_DECODE` | This image can't be read | The file may be damaged. Try re-saving it from the original app | open-logs |
| `E_IMAGE_TOO_LARGE` | Image too large for this browser | Reduce its size first, or use a desktop browser | – |
| `E_CROP_HIDES_ONLY` (info) | Cropped area is hidden, not removed | Use "Remove cropped area" to delete it from the file | – |

`E_NOT_PDF` stays for files that claim to be PDF and aren't.

## 8. Steganography (stretch goal, separate tool)

Doesn't fit the PDF pipeline (image in, image out). Build only after §3–§5.

- **Method:** LSB embedding in PNG pixels. Payload: length, then ciphertext. Encrypt with WebCrypto AES-GCM, key from PBKDF2 over the passphrase. Pixel order shuffled by a keyed PRNG.
- **Capacity:** `(w × h × 3 bits) / 8` minus header, shown before embedding.
- **Output:** PNG only. Embedding into a lossy source means decoding first and writing PNG.
- **Limits stated in the UI:** it doesn't survive JPEG, resizing or most messaging apps. LSB is detectable by steganalysis. It is obscuring, not hiding from an expert.
- **Errors:** payload too large (`E_BAD_OPTIONS`), wrong passphrase or no payload found (new `E_STEGO_NOT_FOUND`).
- **Checks:** extract after embed and compare bytes. A pixel diff shows only the lowest bits changed.
- **Placement:** own panel, not a pipeline op, so the fixed order isn't affected.

## 9. Formats

| Format | Decode | Notes |
|---|---|---|
| JPEG | MuPDF native | Pass-through into PDF |
| PNG | MuPDF native | Pass-through, alpha supported |
| WebP | `createImageBitmap` | Re-encoded to PNG |
| GIF, BMP | `createImageBitmap` | First frame only for GIF |
| AVIF | `createImageBitmap` where available | Feature-detect |
| HEIC/HEIF | Safari only natively | Stretch: WASM decoder (licence and size to be checked) |

Decoding happens in the worker with `createImageBitmap` and `OffscreenCanvas`. The Node/Vitest path needs a fallback (MuPDF `Image` for JPEG/PNG, test fixtures limited to those).

## 10. Build, size and CSP

- No new script origins. WASM codecs, if added, are inlined and need `'wasm-unsafe-eval'` (already present).
- Record the single-file size before and after each codec. Set a size budget in this spec before adding any (open question).
- `img-src` may need `blob:` and `data:` for previews. Check against the current CSP and the hashes test.
- Check `OffscreenCanvas` and `createImageBitmap` work in a worker in Chromium, Firefox and WebKit from `file://` (a spike, like C1–C5 in SPEC).

## 11. Testing

Seams as in `TDD-PLAN.md` (S1 Engine.run, S2 RPC, S3 pure modules, S4 built app). Oracles stay independent:
- `pdfimages -list` / `-all` for embedded image count, size and format.
- `pdftoppm` renders sampled for pixel checks (redaction, crop).
- `qpdf --check` on every output, `qpdf --json` for metadata.
- `exiftool` on extracted or exported images.
- Fixtures: JPEG with EXIF orientation 6 and GPS, PNG with alpha, WebP, a 100 MP+ file for the limit, a corrupt image, a JPEG with an embedded EXIF thumbnail of the original.
- Canary: draw a known pattern, redact a region, confirm no pixel from the region exists in the output stream (raw decompressed bytes, like the existing redaction test).

## 12. Delivery order

Each step is a separate PR with green CI, as in SPEC §10.

1. **Spikes:** `OffscreenCanvas` in worker across browsers from `file://`. Image decode/orientation in MuPDF.js. Size cost of codecs.
2. **Images to PDF:** loader, FileTray, error codes, checks.
3. **Crop:** op, UI tool, pipeline rank and conflicts.
4. **Image redaction polish:** flatten default, pixel-uniform check.
5. **Compress gaps:** SMask handling, image export (§5.4, §5.6).
6. **Metadata scrubber.**
7. **Docs:** README, error codes, SPEC §5.3, TDD-PLAN, licence notices.
8. **Stego tool** (optional).

## 13. Open questions

- **Review: retained original images (§2).** Measure memory on large batches and set a cap. Prove originals never reach an output after redact, crop or scrub (add a canary test). Revisit dropping the retention and the Merge to PDF layout options if either is a problem.
- Size budget for the single file if WASM codecs are added.
- Does MuPDF.js honour EXIF orientation when embedding JPEG, or must we rotate with `cm`?
- HEIC: worth a WASM decoder, given licence and size?
- Single-page `true` crop on vector pages: redact-outside-box vs render-to-image. Which preserves the user's expectation of "removed"?
- Should the scrubber also run automatically on every output (opt-out), as the safest default?

## 14. As built

What the code does where it differs from, or adds to, the text above.

- **Save as, not an Export op.** Image mode has a "Save as" section (PNG, JPEG, WebP, quality) that applies whenever "Merge to PDF" is off. The engine method is `Engine.exportImages` (§5.6). WebP needs `OffscreenCanvas`, so the option only shows where it exists.
- **Image compress** is `compress` with a new `maxImageSide` option plus `jpegQuality`. Images are re-saved as JPEG even when they already fit, and a soft mask (transparency) is resampled with its image instead of being skipped. `/Mask` (colour-key and stencil masks) is still skipped with `E_DOWNSAMPLE_UNSUPPORTED`.
- **Pixel size = point size.** The loader ignores a file's declared density, so one pixel is one page point and "Save as" at scale 1 is pixel-exact.
- **EXIF.** MuPDF ignores orientation and copies JPEG bytes whole, EXIF and GPS included, so `images.ts` reads the orientation, applies it with the page matrix, and strips APP1/APP3–13/COM segments from the JPEG (keeps JFIF, ICC, Adobe). `scrub` does the same for JPEGs inside any PDF.
- **Crop** raster pages (no text) are rebuilt from the cropped pixels as PNG, at the page's finest image resolution; a transparent area becomes white paper. Pages with text keep their content, lose everything outside the box by redaction (glyphs touching the box edge go too), and get a smaller MediaBox and CropBox.
- **Merge to PDF.** `merge` takes `layout`. With a4/letter every page is laid out again from its original image; a document with no original (a cropped or redacted one) is laid out from its page rendered at 1 pt per pixel. `fit` copies pages as they are.
- **Originals** are held per loaded document in the engine (`StoredDoc.original`) and released with it. Review items in §13 stay open.
- **Batch.** With no Crop or Redact step, Image mode runs on every open image. With either, it runs on the selected file, like Redact in PDF mode.
- **Include in download.** Each open image has a tick, shown both at the start of its row in the Files list and in the top-left corner of its tile in the Pages panel. Both are bound to one shared map, `includeInDownload: Record<DocId, boolean>` in `state/docs.svelte.ts` (like `boxes` and `crops`), so ticking either one updates the other. An image is ticked when it opens, and its entry is deleted when it is closed. "Select all" and "Deselect all" sit in both the Files header and the Pages header and set every open image's tick. Image mode only: PDF mode shows no ticks.
  - **Not the selected file.** "Selected" above means the active file (`ui.activeId`), which Crop and Redact run on. Ticks do not change that, and do not change what runs: every image the batch rule picks is still processed. They only decide which of the resulting image files `download()` saves (single file, or zip when two or more are left). The job records the input behind each output (`JobResult.sources`) to do this.
  - **Nothing ticked.** If no output's image is ticked, the download shows `E_NO_SELECTION` ("Nothing selected") and saves nothing, rather than an empty zip. The images were still processed and checked; tick at least one and run again to save it.
  - **Out of scope.** Merge to PDF ignores the ticks (it uses the Pages panel order and its remove button). PDF-mode Rasterise image output ignores them. "Keep working on the output" opens every output image, ticked or not.
- **Mode switch** releases a finished job's outputs. "Keep working on the output" after Merge to PDF opens the PDF in PDF mode.
- **Not built:** steganography (§8), WASM codecs (§5.3), HEIC, a pipeline `crop` step in PDF mode (by decision).
- **Added:** `E_CROP_HIDES_ONLY`, `E_IMAGE_DECODE`, `E_IMAGE_TOO_LARGE`, `E_UNSUPPORTED_FORMAT` (`E_STEGO_NOT_FOUND` waits for §8). Pipeline order is `decrypt → merge/split → crop → redact → rasterise → compress → scrub → encrypt`, with crop conflicting with split, merge and redact.

## 15. Flagged for the next dev cycle

Gaps in tests and checks left by the first implementation. Close these first.

**Not run at all**
- Playwright specs (`test/e2e/images.spec.ts` and the existing suite) have not run against this build. The dev box has no browser.
- The Image mode UI has never been opened in a browser: toggle placement, crop drawing and dimming, per-mode file lists and page grid, Save as, zip download, "Keep working on the output".
- The §12 step 1 spikes: `OffscreenCanvas` and `createImageBitmap` inside the worker from `file://` in Chromium, Firefox and WebKit.

**Run only against stand-ins**
- WebP/AVIF decode and WebP encode are tested with injected fakes, not a real browser codec.
- The 100 MP limit test uses a JPEG header that claims the size, not a real large file.

**Oracles skipped on the dev box**
- poppler (`pdftotext`, `pdfinfo`, `pdfimages`, `pdftoppm`), `qpdf` and `exiftool` are missing there, so `assertValidPdf` does nothing and 12 older tests fail. New tests use MuPDF renders and raw-byte scans instead. Re-run everything on a machine with the tools, and add `pdfimages`, `pdftoppm` and `exiftool` checks to the image tests (SPEC §11).
- CI must have every oracle (the existing `CI` guard does this for the old set; add `exiftool`).

**Missing coverage**
- Crop on a rotated or offset-CropBox page is checked by pixels only, not by an independent renderer.
- No test of Merge to PDF with mixed rotation (`PageRef.rotate`) under a4/letter.
- No test of progressive or CMYK JPEGs through the loader and `scanJpeg`.
- Transparent PNG through crop (flattens to white) has no test or UI warning.
- Redact "Keep file as is" on JPEG pages is checked for the canary, but not on PNG pages.
- `TDD-PLAN.md` has no image steps yet.

**Still open from §13**
- Memory cap and a canary test for the retained originals.
- Single-file size budget before any WASM codec is added.
