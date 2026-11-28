// Vite plugins that make dist/index.html a single file that runs from file://
// under a strict CSP.

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type { Plugin } from "vite";

const WASM_PATH = "node_modules/mupdf/dist/mupdf-wasm.wasm";
const WASM_ID = "virtual:mupdf-wasm";

/**
 * MuPDF looks for its .wasm next to itself via `new URL(..., import.meta.url)`.
 * In a single-file build there is no "next to itself", and Vite would try to
 * emit the 10 MB file as an asset. Point those lookups at the page instead;
 * they are never used because `wasm-setup.ts` hands MuPDF the bytes.
 */
export function mupdfNoImportMeta(): Plugin {
  return {
    name: "paperjam:mupdf-no-import-meta",
    enforce: "pre",
    transform(code, id) {
      if (!/node_modules[\\/]mupdf[\\/]dist[\\/].*\.js$/.test(id)) return null;
      // A fixed, valid base URL: inside a blob: worker location.href is not one.
      return {
        code: code
          .replaceAll("import.meta.url", JSON.stringify("file:///mupdf/"))
          // Node-only branch, never taken in a browser. Left as a dynamic
          // import, the bundler would add a module-only preload helper.
          .replace(/import\("(?:node:)?(?:module|fs)"\)/g, 'Promise.reject(new Error("node only"))'),
        map: null,
      };
    },
  };
}

/** `virtual:mupdf-wasm` exports the MuPDF WASM as a gzip + base64 string. */
export function mupdfWasm(): Plugin {
  return {
    name: "paperjam:mupdf-wasm",
    resolveId: (id) => (id === WASM_ID ? "\0" + WASM_ID : null),
    load(id) {
      if (id !== "\0" + WASM_ID) return null;
      const b64 = gzipSync(readFileSync(WASM_PATH), { level: 9 }).toString("base64");
      return `export default ${JSON.stringify(b64)};`;
    },
  };
}

const sha256 = (s: string) => `'sha256-${createHash("sha256").update(s, "utf8").digest("base64")}'`;

/** The offline build's CSP (SPEC §4.2). `<hashes>` are filled in per build. */
export function cspFor(scriptHashes: string[], styleHashes: string[]): string {
  return [
    "default-src 'none'",
    ["script-src 'self' 'wasm-unsafe-eval'", ...scriptHashes].join(" "),
    ["style-src 'self'", ...styleHashes].join(" "),
    "img-src 'self' blob: data:",
    "worker-src 'self' blob:",
    "connect-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

/** Inline <script>/<style> bodies of an HTML document. */
export function inlineBodies(html: string, tag: "script" | "style"): string[] {
  const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "gi");
  return [...html.matchAll(re)].map((m) => m[1]!).filter((b) => b.length > 0);
}

/**
 * After the single-file plugin has inlined everything, hash each inline
 * script and style into the CSP meta tag (placeholder `__CSP__`), then write
 * dist/SHA256SUMS.
 */
export function cspHashes(): Plugin {
  let outDir = "dist";
  let failed = false;
  return {
    name: "paperjam:csp-hashes",
    enforce: "post",
    configResolved(c) {
      outDir = c.build.outDir;
    },
    buildEnd(error) {
      failed = !!error;
    },
    // Runs on the written file: other plugins inline scripts/styles during
    // generateBundle, so only the file on disk is final.
    closeBundle() {
      if (failed) return; // don't mask the real error
      const htmlPath = join(outDir, "index.html");
      const src = readFileSync(htmlPath, "utf8");
      if (!src.includes("__CSP__")) throw new Error("index.html has no __CSP__ placeholder");
      const csp = cspFor(inlineBodies(src, "script").map(sha256), inlineBodies(src, "style").map(sha256));
      writeFileSync(htmlPath, src.replace("__CSP__", csp));

      const files = readdirSync(outDir).filter((f) => f !== "SHA256SUMS").sort();
      const sums = files.map((f) => `${createHash("sha256").update(readFileSync(join(outDir, f))).digest("hex")}  ${f}`);
      writeFileSync(join(outDir, "SHA256SUMS"), sums.join("\n") + "\n");
    },
  };
}

const WORKER_ID = "virtual:engine-worker";
const NODE_ONLY = ["module", "node:fs", "node:module", "fs"];

/**
 * `virtual:engine-worker` exports the engine worker's source as a string, to
 * start with `new Worker(blobURL)` as a CLASSIC worker. Chromium refuses
 * module workers from blob: URLs on file:// pages, and MuPDF uses top-level
 * await, so the bundle is wrapped in an async function (like the page itself
 * was in the original build). Built separately, as one chunk.
 */
export function engineWorker(entry: string, define: Record<string, string>): Plugin {
  let mode = "production";
  return {
    name: "paperjam:engine-worker",
    configResolved(c) {
      mode = c.mode;
    },
    resolveId: (id) => (id === WORKER_ID ? "\0" + WORKER_ID : null),
    async load(id) {
      if (id !== "\0" + WORKER_ID) return null;
      const { build } = await import("vite");
      const result = await build({
        configFile: false,
        mode,
        logLevel: "warn",
        define,
        plugins: [mupdfNoImportMeta(), mupdfWasm()],
        build: {
          write: false,
          modulePreload: false,
          minify: true,
          target: "es2022",
          rollupOptions: {
            input: entry,
            external: NODE_ONLY,
            output: { format: "es", inlineDynamicImports: true },
          },
        },
      });
      const outputs = (Array.isArray(result) ? result : [result]) as { output: { type: string; code?: string }[] }[];
      const chunks = outputs.flatMap((o) => o.output).filter((c) => c.type === "chunk");
      if (chunks.length !== 1) this.error(`engine worker must be one chunk, got ${chunks.length}`);
      const code = chunks[0]!.code!;
      // A classic script can't contain module syntax: let the JS engine
      // decide, by parsing the bundle as an async function body.
      try {
        const AsyncFunction = (async () => {}).constructor as new (body: string) => unknown;
        new AsyncFunction(code);
      } catch (e) {
        const at = code.indexOf("import.meta");
        this.error(`engine worker can't run as a classic script: ${(e as Error).message}${at >= 0 ? ` near: ${code.slice(Math.max(0, at - 80), at + 60)}` : ""}`);
      }
      // Start-up failures go to the boot module (calls then get E_WASM_INIT);
      // anything else is rethrown so the page sees a worker error.
      const wrapped = `(async()=>{\n${code}\n})().catch((e)=>{const f=globalThis.__engineBootFailed;if(f)f(e);else setTimeout(()=>{throw e})});`;
      return `export default ${JSON.stringify(wrapped)};`;
    },
  };
}
