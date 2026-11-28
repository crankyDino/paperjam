# paperjam — Phase 3 Spec: Server, Self-hosting & Native Tooling

Status: Draft
Repo: https://github.com/crankyDino/paperjam
Depends on: Phase 2 (`SPEC.md`) complete. Phase 3 relies on the `Engine` contract, `router.ts`, `AppError` model and the logfmt logger + allowlist.
Date: 2026-11-28

## 0. Scope

Everything that isn't browser-native:
- Go server "heavy lane" for large/batch jobs and native-only ops
- Native tools: Ghostscript (image compression), mutool, OCRmyPDF (OCR)
- Server log files and env-based configuration
- Self-hosting: static app hosting + server deployment

Phase 2 behaviour stays the default. The offline build (`connect-src 'none'`) remains a supported, separate target.

## 1. Go server heavy lane

### 1.1 Behaviour
Builds on the Phase 2 `Engine` contract and `router.ts`: the router gains a `remote` target that implements the same `Engine` interface.

- **When it's used:** file over a size threshold (lower on mobile), batch jobs, or server-only ops (Ghostscript image compression, OCR).
- **Never uploads by default.** An explicit per-job consent dialog names the server.
- **Ordering:** server ops run first. Redact and encrypt stay in the browser, so the server never sees passwords or unredacted content unless the user consents.
- **Server:** Go `net/http`. `POST /jobs` (streamed to tmpfs), `GET /jobs/{id}` (SSE progress), `GET /jobs/{id}/result`. Uses pdfcpu in-process; `gs`, `mutool` and `ocrmypdf` via `exec.CommandContext` with timeouts.
- **Hardening:** container with no network, CPU, memory and pid limits, read-only root, Ghostscript `-dSAFER`, no content logging, delete after download or TTL, auth + TLS.
- **Builds:** separate "server-enabled" target with `connect-src https://<server>`. The offline build stays `connect-src 'none'`.

### 1.2 Server-only ops
| Op | Tool | Notes |
|---|---|---|
| Compress (max) | Ghostscript `pdfwrite` | Image downsampling beyond what the browser path can do |
| OCR | OCRmyPDF (tesseract) | Adds a text layer to scanned/rasterised PDFs |
| Large merge/split/rasterise | pdfcpu / mutool | Above the in-browser size threshold |

### 1.3 Hardening
- Treat every PDF as hostile input.
- Tools run in a container with no network, CPU, memory and pid limits, and a read-only root.
- `exec.CommandContext` with a timeout per job. Ghostscript always runs with `-dSAFER`.
- tmpfs work dir. Delete jobs after download or `PAPERJAM_JOB_TTL`.
- Auth token required. TLS terminated at the reverse proxy.

### 1.4 Browser integration
- "Server-enabled" build target: `connect-src {PAPERJAM_PUBLIC_ORIGIN}`.
- Router sends a job to the server only for server-only ops or above the size threshold, and **only after a per-job consent dialog** naming the server.
- Server errors map to the Phase 2 `AppError` catalogue. Add codes:

| Code | Toast title | Hint | Actions |
|---|---|---|---|
| `E_SERVER_UNREACHABLE` | Can't reach the server | Check your connection or the server address in Settings. Local ops still work | retry |
| `E_SERVER_AUTH` | Server rejected the request | Check the access token in Settings | open-settings |
| `E_SERVER_TOO_LARGE` | File exceeds the server limit | Split it first, or ask the admin to raise `PAPERJAM_MAX_UPLOAD_MB` | – |
| `E_SERVER_TIMEOUT` | The server took too long | Try a lighter preset or fewer pages | retry |
| `E_SERVER_BUSY` | Server is busy | Wait a moment and retry | retry |

## 2. Server logging
Log **files** are written only by the Go server (§1). The browser app never writes log files. It keeps logs in memory, and users get them with "Download `.log`". So the browser needs no file-system permissions and leaves nothing behind on shared machines.

The server's log path and behaviour are set in its env file (§3), not the UI:
- Files: `<PAPERJAM_LOG_DIR>/paperjam-YYYY-MM-DD.log`, logfmt, one line per entry. Same format and same field allowlist + scrubber as the browser (Phase 2 spec §8.4), shared as one spec and tested by the same canary test.
- Rotation: daily files, delete after `PAPERJAM_LOG_RETENTION_DAYS`, also roll when a file exceeds `PAPERJAM_LOG_MAX_SIZE_MB`.
- `PAPERJAM_LOG_DIR=-` writes to stdout instead (Docker/journald).
- If the directory isn't writable at startup, the server logs one error to stderr and exits non-zero (fail fast, so a misconfiguration is caught at deploy).
- Request/job logs never include upload file names, contents, passwords or client IPs. IPs belong in the reverse proxy's logs, if anywhere.

## 3. Configuration (env file)
The Go server reads all config from environment variables, loaded from `.env` (or set by Docker/systemd). The repo ships `.env.example`, while `.env` is git-ignored. CLI flags override env values. Invalid values fail at startup.

```dotenv
# .env.example — paperjam server

# --- Server ---
PAPERJAM_ADDR=127.0.0.1:8080          # bind address; keep behind a reverse proxy
PAPERJAM_PUBLIC_ORIGIN=https://paperjam.example.com   # used for CORS + browser connect-src
PAPERJAM_AUTH_TOKEN=                  # required; long random string (or use proxy auth)

# --- Jobs ---
PAPERJAM_WORK_DIR=/tmp/paperjam       # tmpfs recommended
PAPERJAM_MAX_UPLOAD_MB=500
PAPERJAM_JOB_TIMEOUT=10m
PAPERJAM_JOB_TTL=15m                  # delete job + output after this, or on download
PAPERJAM_MAX_CONCURRENT_JOBS=2

# --- Tools ---
PAPERJAM_GS_PATH=/usr/bin/gs
PAPERJAM_MUTOOL_PATH=/usr/bin/mutool
PAPERJAM_OCR_ENABLED=false
PAPERJAM_OCRMYPDF_PATH=/usr/bin/ocrmypdf

# --- Logging (server only, §2) ---
PAPERJAM_LOG_ENABLED=true
PAPERJAM_LOG_DIR=/var/log/paperjam    # "-" = stdout (Docker/journald)
PAPERJAM_LOG_LEVEL=event              # event | warn | error | debug
PAPERJAM_LOG_VERBOSE=false            # true = debug entries + full stack traces
PAPERJAM_LOG_RETENTION_DAYS=7
PAPERJAM_LOG_MAX_SIZE_MB=50
```

Matching flags: `--addr`, `--log-dir`, `--log-level`, `--log-verbose`, and so on (`PAPERJAM_X_Y` → `--x-y`).

In Docker Compose, use `env_file: .env` and mount `PAPERJAM_LOG_DIR` as a volume, or use `-` with `docker logs`.

## 4. Self-hosting
The browser app is a single static file: no backend, database or secrets. It works from any static host, or opened from disk.

### 4.1 Requirements
- Any static web server. HTTPS is recommended: some browser APIs need a secure context.
- Serve `index.html` with:
  - gzip/brotli compression (the file is several MB with the WASM inlined)
  - the CSP as an **HTTP header**, mirroring the meta tag
  - `Cache-Control: no-cache` on `index.html`
- Publish `SHA256SUMS` next to it so users can verify the file.

### 4.2 nginx
```nginx
server {
    listen 443 ssl http2;
    server_name paperjam.example.com;

    ssl_certificate     /etc/ssl/paperjam/fullchain.pem;
    ssl_certificate_key /etc/ssl/paperjam/privkey.pem;

    root /var/www/paperjam;
    index index.html;

    gzip on;
    gzip_types text/html application/javascript text/css application/wasm;

    add_header Content-Security-Policy "default-src 'none'; script-src 'self' 'wasm-unsafe-eval' <hashes>; style-src 'self' <hashes>; img-src 'self' blob: data:; worker-src 'self' blob:; connect-src 'none'" always;
    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy no-referrer always;
    add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;
    add_header Cross-Origin-Opener-Policy same-origin always;

    location = /index.html { add_header Cache-Control "no-cache" always; }
    location / { try_files $uri =404; }
}
```
Note: `add_header` inside a `location` block replaces the server-level headers. Either repeat the security headers inside `location = /index.html` or use an `include` snippet. CI (§5) asserts the headers are present.

### 4.3 Caddy
```caddy
paperjam.example.com {
    root * /var/www/paperjam
    encode zstd gzip
    file_server

    header {
        Content-Security-Policy "default-src 'none'; script-src 'self' 'wasm-unsafe-eval' <hashes>; style-src 'self' <hashes>; img-src 'self' blob: data:; worker-src 'self' blob:; connect-src 'none'"
        X-Content-Type-Options nosniff
        Referrer-Policy no-referrer
        Permissions-Policy "camera=(), microphone=(), geolocation=()"
        Cross-Origin-Opener-Policy same-origin
    }
    @index path / /index.html
    header @index Cache-Control "no-cache"
}
```
Caddy handles TLS automatically.

### 4.4 Other options
- **Homelab:** a small LXC/container running Caddy or nginx. This replaces the current Python-static-server-behind-nginx guide, since there's no reason to have the Python layer.
- **Docker:** `FROM caddy:alpine`, copy `dist/` and the Caddyfile. Publish the image from CI.
- **Static hosts** (GitHub Pages, Cloudflare Pages): set the headers via a `_headers` file where the host supports it. Otherwise the meta CSP still applies.
- **Offline:** download `index.html` and verify it against `SHA256SUMS`.

### 4.5 Go server
Ship a Docker image (Go binary + Ghostscript + MuPDF + optional OCRmyPDF) and a compose file with the §1.3 hardening built in. Put a reverse proxy in front for TLS and auth. All server config, including log files, comes from the env file (§3).

## 5. Testing
| Level | Tool | Scope |
|---|---|---|
| Server unit | `go test` | Job lifecycle, TTL cleanup, config parsing + validation, error mapping |
| Tool integration | `go test` + fixtures | Ghostscript/mutool/OCRmyPDF outputs validated with `qpdf --check` and `pdftotext` |
| Log privacy | `go test` | The Phase 2 canary test, run against server log files and stdout |
| Config | `go test` | Invalid env values fail at startup. Unwritable log dir exits non-zero |
| Hardening | CI | Container has no network egress. Resource limits are enforced. A hostile-PDF fixture set doesn't escape or crash the server |
| Self-host | CI | Build the nginx and Caddy containers, fetch `/`, assert CSP + security headers and gzip/brotli |
| E2E | Playwright | Server-enabled build: consent dialog, job progress, result download, each `E_SERVER_*` toast |

## 6. Roadmap (Phase 3)
1. **Self-hosting (static app):** nginx + Caddy configs, Docker image, header CI test. Replace the old Python/nginx hosting guide.
2. **Go server skeleton:** `net/http`, env/flag config + validation, `.env.example`, auth, job lifecycle, TTL cleanup.
3. **Server logging:** logfmt file writer, rotation, stdout mode, shared allowlist + canary test.
4. **Hardened container:** Dockerfile, compose file, limits, no-network tool sandbox.
5. **Native ops:** Ghostscript max compression, then large merge/split/rasterise.
6. **Browser integration:** server-enabled build, router `remote` target, consent dialog, `E_SERVER_*` errors.
7. **OCR:** OCRmyPDF, behind `PAPERJAM_OCR_ENABLED`.
8. **Docs:** self-hosting guide, env reference, server security notes.

Each step is a separate PR with green CI.

## 7. Open questions
- Size threshold for routing to the server (desktop vs mobile).
- Auth model: static token vs reverse-proxy auth (e.g. Authelia/OIDC).
- Licensing: Ghostscript is AGPL, compatible with the project's AGPL-3.0, but ship its notices in the image.
- Should OCR also be offered in-browser (tesseract.js) despite the bundle size?
