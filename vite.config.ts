import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vitest/config";
import { viteSingleFile } from "vite-plugin-singlefile";
import { cspHashes, mupdfNoImportMeta, mupdfWasm } from "./build/plugins.ts";

export default defineConfig({
  base: "./",
  plugins: [
    mupdfNoImportMeta(),
    mupdfWasm(),
    tailwindcss(),
    // Component CSS goes to the stylesheet, never injected at runtime (SPEC §4.2).
    svelte({ compilerOptions: { css: "external" }, emitCss: true }),
    viteSingleFile({ removeViteModuleLoader: true }),
    cspHashes(),
  ],
  worker: {
    format: "es",
    plugins: () => [mupdfNoImportMeta(), mupdfWasm()],
  },
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: true,
    // MuPDF guards its Node-only imports at runtime.
    rollupOptions: { external: ["module", "node:fs", "node:module", "fs"] },
  },
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    testTimeout: 60_000,
  },
});
