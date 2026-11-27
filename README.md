# Redacted

Offline PDF redaction in your browser that **removes** what you black out, instead of covering it up.

You draw boxes over anything sensitive. The text, image pixels and drawings under each box are deleted from the PDF itself. Everything else stays real, selectable, searchable text. Nothing is uploaded: the app is one local page with no network access.

Forked from [Offline PDF Redactor](https://github.com/vbookshelf/Offline-PDF-Redactor), which flattened every page to an image. That approach is still available as an export mode.

## Use it

1. Download or clone this repo.
2. Open `dist/index.html` by double-clicking it. No install and no server needed.
3. Drop in a PDF, draw boxes, click **Apply redactions**, then **Export redacted PDF**.

Click inside a box to delete it, as long as it hasn't been applied yet. On a phone or tablet, use the **Touch: Draw / Scroll** button in the top bar to switch between drawing and scrolling.

## Export modes

| | True redaction (default) | Flatten to images |
|---|---|---|
| What's under each box | Deleted from the file | Painted black, then the whole page becomes a picture |
| Rest of the document | Unchanged: selectable, searchable, sharp | A picture: not searchable, larger file |
| Content you can't see (hidden layers, invisible text) | Kept, except under boxes | Gone |

Use **Flatten** if you can't be sure what a PDF contains, for example when the app warns you that it has layers.

## What true redaction removes

- **Under each box:** text glyphs (also from embedded drawings, called Form XObjects), image pixels (the image data itself is changed, not just covered), and vector drawings that the box covers.
- **Annotations and form fields:** these are turned into ordinary page content when the file is opened, so they're redacted like anything else. Their hidden text, such as comment bodies and field values, is not kept.
- **Document-wide data, stripped on export:** document info and XMP metadata, bookmarks, attachments, JavaScript and auto-run actions, form data, links, page thumbnails, structure tags, page labels and earlier saved revisions. Fonts are cut down to only the characters still shown.
- **Password protection:** the output is saved without encryption.

## Verification

After export, the app opens the new file from scratch and checks it:

- page count matches;
- no metadata, bookmarks, attachments, forms, scripts or annotations remain;
- no character sits under any box (in Flatten mode: no text at all);
- every box shows as solid black.

If any check fails, the file is **not** downloaded, and you have to confirm before you can download it anyway.

It also **warns** you if text you redacted still appears somewhere you didn't box, such as a name you blacked out on page 1 that's also on page 4.

You can also check the file yourself: open the exported PDF, select all, copy, and paste into a text editor. Or run `pdftotext redacted.pdf -`.

## What it can't protect against

- **Anything outside your boxes stays.** Draw with a margin, because a partly covered letter can still be read.
- **Box size and position** can hint at what was there, like the length of a name. Every redaction method has this problem.
- **Hidden layers** are kept in True mode. The app warns you when a PDF has layers; use Flatten for those.
- Always look over the output before sharing it.

## Security

- **No network access.** A Content-Security-Policy blocks all connections (`connect-src 'none'`), remote scripts, images and `eval`. This was tested in a Chromium-based browser opened from `file://`: `fetch`, `sendBeacon`, `<img>` and `<script>` to remote hosts were all blocked.
- **One PDF engine.** MuPDF (WebAssembly) handles rendering, redaction and verification. This replaces PDF.js 3.11 (affected by CVE-2024-4367) and jsPDF from the original app.
- **Checksums.** `dist/SHA256SUMS` lists the hashes of the built files.

## Develop

Requires [Bun](https://bun.sh).

```sh
bun install
bun test           # engine tests: builds tricky PDFs, redacts them, checks with MuPDF + poppler's pdftotext
bun run typecheck
bun run build      # writes dist/ (WASM inlined so dist/index.html works from file://)
```

| File | Purpose |
|---|---|
| `src/engine.ts` | Open, render, redact, sanitize, export, verify (MuPDF; no DOM, so it's testable) |
| `src/app.ts` | UI: loading, drawing boxes, export flow, report |
| `src/index.html` | Page markup |
| `src/styles.css` | Styles |
| `build.ts` | Bundles everything into a classic script with the WASM embedded (gzip + base64) |
| `test/` | Fixtures (generated, not binary) and tests |

`dist/` is committed so people can download the repo and use it without building.

## License

AGPL-3.0-or-later, because it bundles [MuPDF](https://mupdf.com) (AGPL, © Artifex Software). If you host a modified version, you must offer its source to its users. The UI derives from Offline PDF Redactor (MIT); see `LICENSE-MIT-original` and `NOTICE`.
