# paperjam

An offline PDF and image toolkit that runs in your browser. Nothing is uploaded: the app is one local page with no network access.

![paperjam: controls on the left, the document output on the right](docs/images/screenshot.png)

| Operation | What it does |
|---|---|
| **Redact** | **Removes** what you black out (text, image pixels, drawings), instead of covering it up. Everything else stays real, searchable text. |
| **Merge / Split** | Combine files with pages in any order, rotated or dropped; split by ranges (`1-3,5,7-`), every N pages, or one file per page. |
| **Encrypt / Remove password** | AES-256 only, with print/copy/edit/comment permissions. Remove a password you know. |
| **Rasterise** | Save every page as an image file (PNG or JPEG, at the dpi you pick). Several pages download as one zip. Nothing can be chained after it. To get a PDF whose pages are pictures instead, use Redact's **Flatten to images** mode. |
| **Image mode** | A **PDF \| Image** toggle above the controls. Images: crop (delete what's outside the box), redact, merge into one PDF (fit, A4 or Letter), compress (quality and longest side), scrub EXIF/GPS, save as PNG, JPEG or WebP. Images are converted to PDF pages when opened, so every check below applies to them too. |
| **Compress** | Lossless rewrite, or also shrink images to 150 dpi (balanced) or 96 dpi (small). |

Operations can be chained. They always run in a safe order: remove password → merge/split → crop → redact → rasterise → compress → scrub → encrypt. Rasterise makes image files, so it always comes last: compress, scrub and encrypt can't follow it.

Forked from [Offline PDF Redactor](https://github.com/vbookshelf/Offline-PDF-Redactor), which flattened every page to an image. That approach is still available as the **Flatten to images** redaction mode.

## Use it

1. Clone this repo and build it (needs [Bun](https://bun.sh)): `bun install && bun run build`.
2. Open `dist/index.html` by double-clicking it. No server needed: it's a single file.
3. Open one or more PDFs, pick the operations, adjust their settings, then click **Run and download**.

To redact: draw boxes over anything sensitive on the **Redact** view, click **Apply redactions** to preview the result, then run. Click inside a box to delete it, as long as it hasn't been applied yet. On a phone or tablet, use the **Touch: Draw / Scroll** button in the top bar to switch between drawing and scrolling.

To merge: open several files, arrange pages on the **Pages** view (drag, or focus a page and use <kbd>Alt</kbd>+arrows; <kbd>R</kbd> rotates, <kbd>Delete</kbd> removes), then run **Merge**.

**Keep working on the output** loads the result back in, for example to redact a merged file.

To use it from other devices, see [Host it](#host-it).

## Redaction modes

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
- **Password protection:** the output is saved without encryption, unless you also chain **Encrypt**.

## Verification

Every operation opens its output from scratch and checks it, rather than trusting the code that made it. If any check fails, the file is **not** downloaded, and you have to confirm before you can download it anyway.

| Operation | Checks |
|---|---|
| Redact | page count; no metadata, bookmarks, attachments, forms, scripts or annotations; no character under any box (Flatten: no text at all); every box solid black |
| Merge / Split | page totals; every page has the text of its source page |
| Encrypt | encrypted with AES-256; locked without the password; opens with the user and owner passwords; page count |
| Remove password | opens without a password; page count |
| Rasterise | every image file is re-read: right format (PNG/JPEG), right pixel size, no metadata |
| Compress | page count; text unchanged on every page. Reports sizes before and after |

Redaction also **warns** you if text you redacted still appears somewhere you didn't box, such as a name you blacked out on page 1 that's also on page 4.

You can also check the file yourself: open the exported PDF, select all, copy, and paste into a text editor. Or run `pdftotext redacted.pdf -`. The output's SHA-256 is shown next to the download.

## What it can't protect against

- **Anything outside your boxes stays.** Draw with a margin, because a partly covered letter can still be read.
- **Box size and position** can hint at what was there, like the length of a name. Every redaction method has this problem.
- **Hidden layers** are kept in True mode. The app warns you when a PDF has layers; use Flatten for those.
- **Images with transparency** are kept at full resolution by Compress; the report says so.
- **Passwords can't contain commas** (a limit of MuPDF's save options); the app refuses them rather than cutting them short.
- Always look over the output before sharing it.

## Security

- **No network access.** The page's Content-Security-Policy is:
  ```
  default-src 'none'; script-src 'self' 'wasm-unsafe-eval' <hashes>; style-src 'self' <hashes>;
  img-src 'self' blob: data:; worker-src 'self' blob:; connect-src 'none';
  object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'
  ```
  `connect-src 'none'` blocks every connection. The inlined script and stylesheet are allowed by SHA-256 hashes the build computes, so there is no `'unsafe-inline'` and no `'unsafe-eval'`. `'wasm-unsafe-eval'` is the one relaxation: WebAssembly needs it. The test suite opens the built file from `file://` and asserts zero network requests and zero CSP violations.
- **One PDF engine.** MuPDF (WebAssembly) does all parsing, rendering, redaction, encryption and verification, in a Web Worker. This replaces PDF.js 3.11 (affected by CVE-2024-4367) and jsPDF from the original app.
- **Checksums.** `dist/SHA256SUMS` lists the hash of the built file.

## Privacy and logs

The app keeps a log in memory to help diagnose problems (**Logs** in the top bar: filter, copy, download as `.log`, clear). It's gone when you close the tab, and only settings are saved (in `localStorage`).

- One line per entry, in `logfmt`: `2026-11-28T10:15:05.411Z level=event evt=op.done op=compress doc=d3f… in_kb=840 out_kb=512 ms=1204`.
- Only an allowlisted set of fields can be logged: random document IDs, counts, sizes, timings, settings and error codes. **Never** file names, file contents, extracted text, passwords, box positions or metadata values. A test runs every operation on a file whose name, text and password are canary strings and checks that none of them reach the log.
- **Settings → Logging** turns logging off, or on **verbose** mode, which adds debug entries and stack traces with paths and file names removed.

Error messages say what happened and what you can do. Each has a code, listed in [docs/error-codes.md](docs/error-codes.md).

## Develop

Requires [Bun](https://bun.sh). Tests also use poppler (`pdftotext`, `pdfinfo`, `pdfimages`), `unzip`, and `qpdf` when installed, as independent checks on the output. In CI all of them are required.

```sh
bun install
bun run test        # Vitest: every operation on generated PDFs, the worker protocol, logging, errors
bun run typecheck   # TypeScript 7 + svelte-check
bun run build       # writes dist/index.html (one file: JS, CSS, worker and WASM inlined)
bun run build:e2e   # same, with test hooks, into dist-e2e/
bunx playwright install chromium firefox webkit
bun run test:e2e    # Playwright on dist/ from file:// (WebKit runs in CI, or with PW_WEBKIT=1)
bun run check       # all of the above
```

| Path | Purpose |
|---|---|
| `src/contracts.ts` | Types shared by UI, worker and (later) server: `Engine`, ops, reports, errors |
| `src/engine/` | MuPDF engine, framework-free: `core.ts`, `ops/*.ts`, `verify/*.ts`, `local.ts`, worker entry |
| `src/rpc.ts`, `src/protocol.ts` | Typed worker client: transferable buffers, progress, crash recovery |
| `src/router.ts` | Where ops run (local for now), logging, errors → `AppError` |
| `src/pipeline.ts` | Op order, invalid chains, running a chain |
| `src/errors.ts`, `src/log.ts` | Error catalogue; allowlisted logfmt logger |
| `src/ranges.ts`, `src/zip.ts` | Page-range parser; store-only zip writer |
| `src/app/` | Svelte 5 UI: components and runes state |
| `build/plugins.ts` | Single-file build: inlined WASM, classic worker, CSP hashes, `SHA256SUMS` |
| `test/engine`, `test/unit` | Vitest tests (fixtures are generated, not binary) |
| `test/e2e` | Playwright tests |
| `docs/roadmap/` | Specs and the TDD plan |

`dist/` is not committed; build it yourself.

## Host it

`dist/` holds one static file, `index.html` (plus `SHA256SUMS`). Any static web server can serve it; PDFs are still processed only in the visitor's browser.

The setup below runs the app on one machine and serves it through an existing nginx on another. Replace `APP_IP`, `NGINX_IP` and the ports with yours.

### App server (`APP_IP`)

Create the folder and a systemd service that serves it with Python's built-in server, as a normal user:

```sh
sudo mkdir -p /var/www/paperjam && sudo chown $USER:$USER /var/www/paperjam
```

`/etc/systemd/system/paperjam.service`:

```ini
[Unit]
Description=paperjam static files
After=network-online.target
Wants=network-online.target

[Service]
User=youruser
ExecStart=/usr/bin/python3 -m http.server 1122 --bind APP_IP -d /var/www/paperjam
Restart=always
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
ReadOnlyPaths=/var/www/paperjam
InaccessiblePaths=/run/docker.sock /var/run/docker.sock

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl daemon-reload && sudo systemctl enable --now paperjam
sudo ufw allow from NGINX_IP to any port 1122 proto tcp   # only nginx may reach it
```

`User=` must be an existing account. `InaccessiblePaths` stops the server from reaching Docker if that user is in the `docker` group.

### nginx server (`NGINX_IP`)

`/etc/nginx/sites-available/paperjam`:

```nginx
server {
    listen 8081;
    server_name NGINX_IP;   # or your domain, with listen 80/443

    location / {
        proxy_pass http://APP_IP:1122;
    }

    add_header Content-Security-Policy "frame-ancestors 'none'" always;
    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy no-referrer always;
}
```

```sh
sudo ln -s /etc/nginx/sites-available/paperjam /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo ufw allow from 192.168.0.0/24 to any port 8081 proto tcp   # your LAN
```

The headers stop other sites from framing the page; a `<meta>` CSP can't do that. With a public domain, use `listen 80`, set `server_name` to it and run `sudo certbot --nginx -d <domain>`.

### Deploy

From your dev machine:

```sh
bun run build && rsync -avz --delete dist/ youruser@APP_IP:/var/www/paperjam/
```

No restart needed. Check with `curl -s http://NGINX_IP:8081/ | grep -o '<title>.*</title>'`, which should print `<title>paperjam</title>`. Then open `http://NGINX_IP:8081/` from another device: a curl on the nginx server itself bypasses its firewall, so it doesn't prove other devices can connect.

### Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Browser: "connection has timed out" | nginx server's firewall drops port 8081 | `sudo ufw status \| grep 8081`; if empty, add the `ufw allow` rule above |
| Times out even with the rule | The browser's device isn't on the subnet you allowed (VPN, guest Wi-Fi, other subnet) | Allow its subnet, or `sudo ufw allow 8081/tcp` |
| `502 Bad Gateway` | nginx can't reach the app server | On the app server: `systemctl status paperjam`; `ufw` rule for `NGINX_IP` on 1122 |
| Service fails with `status=217/USER` | `User=` names an account that doesn't exist | Fix `User=`, then `sudo systemctl daemon-reload && sudo systemctl reset-failed paperjam && sudo systemctl restart paperjam` |
| Directory listing instead of the app | Nothing deployed yet | Run the deploy command |

## License

AGPL-3.0-or-later, because it bundles [MuPDF](https://mupdf.com) (AGPL, © Artifex Software). If you host a modified version, you must offer its source to its users. The UI derives from Offline PDF Redactor (MIT); see `LICENSE-MIT-original` and `NOTICE`.
