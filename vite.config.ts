import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vitest/config";
import { viteSingleFile } from "vite-plugin-singlefile";
import { readFileSync } from "node:fs";
import { cspHashes, engineWorker, mupdfNoImportMeta, mupdfWasm } from "./build/plugins.ts";

const version = (path: string) => (JSON.parse(readFileSync(path, "utf8")) as { version: string }).version;

const define = {
  __APP_VERSION__: JSON.stringify(version("package.json")),
  __ENGINE_VERSION__: JSON.stringify(version("node_modules/mupdf/package.json")),
};

export default defineConfig({
  base: "./",
  define,
  plugins: [
    engineWorker("src/engine/worker.entry.ts", define),
    tailwindcss(),
    // Component CSS goes to the stylesheet, never injected at runtime (SPEC §4.2).
    svelte({ compilerOptions: { css: "external" }, emitCss: true }),
    viteSingleFile({ removeViteModuleLoader: true }),
    cspHashes(),
  ],
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: true,
  },
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    testTimeout: 60_000,
  },
});
