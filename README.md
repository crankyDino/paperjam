# paperjam

Offline PDF redaction in your browser that **removes** what you black out, instead of covering it up.

You draw boxes over anything sensitive. The text, image pixels and drawings under each box are deleted from the PDF itself. Everything else stays real, selectable, searchable text. Nothing is uploaded: the app is one local page with no network access.

Forked from [Offline PDF Redactor](https://github.com/vbookshelf/Offline-PDF-Redactor), which flattened every page to an image. That approach is still available as an export mode.

## Use it

1. Clone this repo and build it (needs [Bun](https://bun.sh)): `bun install && bun run build`.
2. Open `dist/index.html` by double-clicking it. No server needed. Keep the files in `dist/` together.
3. Drop in a PDF, draw boxes, click **Apply redactions**, then **Export redacted PDF**.

To use it from other devices, see [Host it](#host-it).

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

`dist/` is not committed; build it yourself.

## Host it

`dist/` holds three static files (`index.html`, `styles.css`, `app.bundle.js`). Any static web server can serve them; PDFs are still processed only in the visitor's browser.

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
