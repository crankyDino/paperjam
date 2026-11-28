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
      return { code: code.replaceAll("import.meta.url", "globalThis.location.href"), map: null };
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
  return {
    name: "paperjam:csp-hashes",
    enforce: "post",
    configResolved(c) {
      outDir = c.build.outDir;
    },
    // Runs on the written file: other plugins inline scripts/styles during
    // generateBundle, so only the file on disk is final.
    closeBundle() {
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
