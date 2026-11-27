// Builds dist/: a page you can open by double-clicking, with no server.
//
// Chrome refuses ES modules and fetch() on file:// pages, so instead of
// loading mupdf.js + mupdf-wasm.wasm separately we:
//   1. bundle the app and MuPDF into one ES module with Bun,
//   2. rewrite MuPDF's import.meta.url uses (unused once the WASM is supplied),
//   3. gzip + base64 the WASM and hand it to MuPDF as `wasmBinary`,
//   4. wrap it all in an async function so it runs as a classic <script>.

import { createHash } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import type { BunPlugin } from "bun";

const OUT = "dist";
const WASM = "node_modules/mupdf/dist/mupdf-wasm.wasm";

const stripImportMeta: BunPlugin = {
  name: "mupdf-no-import-meta",
  setup(build) {
    build.onLoad({ filter: /node_modules[\\/]mupdf[\\/]dist[\\/].*\.js$/ }, async (args) => {
      const src = await Bun.file(args.path).text();
      return { contents: src.replaceAll("import.meta.url", "globalThis.location.href"), loader: "js" };
    });
  },
};

const result = await Bun.build({
  entrypoints: ["src/app.ts"],
  target: "browser",
  format: "esm",
  minify: true,
  // Only reached on Node (guarded by a runtime check inside MuPDF).
  external: ["module", "node:fs"],
  plugins: [stripImportMeta],
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
const bundle = await result.outputs[0]!.text();

// A classic script can't contain module syntax. Let the JS engine decide:
// parse the bundle as the body of an async function (never executed).
try {
  const AsyncFunction = (async () => {}).constructor as new (body: string) => unknown;
  new AsyncFunction(bundle);
} catch (e) {
  console.error("Bundle can't run as a classic script:", (e as Error).message);
  process.exit(1);
}

const wasm = await Bun.file(WASM).bytes();
const wasmB64 = Buffer.from(Bun.gzipSync(wasm, { level: 9 })).toString("base64");

const script = `/*! Redacted — AGPL-3.0-or-later. Includes MuPDF.js (C) Artifex Software, Inc., AGPL-3.0-or-later. */
(async () => {
"use strict";
const b64 = "${wasmB64}";
const bin = typeof Uint8Array.fromBase64 === "function" ? Uint8Array.fromBase64(b64) : (() => {
  const s = atob(b64), u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u;
})();
const stream = new Blob([bin]).stream().pipeThrough(new DecompressionStream("gzip"));
globalThis.$libmupdf_wasm_Module = { wasmBinary: new Uint8Array(await new Response(stream).arrayBuffer()) };
${bundle}
})().catch((e) => {
  const s = document.getElementById("status");
  if (s) { s.textContent = "Failed to start the PDF engine: " + (e && e.message || e); s.className = "error"; }
  console.error(e);
});
`;

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
await Bun.write(`${OUT}/app.bundle.js`, script);
await Bun.write(`${OUT}/index.html`, Bun.file("src/index.html"));
await Bun.write(`${OUT}/styles.css`, Bun.file("src/styles.css"));

const sums = await Promise.all(
  ["index.html", "styles.css", "app.bundle.js"].map(async (f) => {
    const h = createHash("sha256").update(await Bun.file(`${OUT}/${f}`).bytes()).digest("hex");
    return `${h}  ${f}`;
  }),
);
await Bun.write(`${OUT}/SHA256SUMS`, sums.join("\n") + "\n");

const mb = (n: number) => (n / 1024 / 1024).toFixed(1) + " MB";
console.log(`dist/app.bundle.js  ${mb(script.length)}  (WASM ${mb(wasm.length)} → gzip+base64 ${mb(wasmB64.length)})`);
console.log(sums.join("\n"));
