// Web Worker entry. The worker is bundled into one chunk, where modules run
// in import order and each top-level await completes before the next module
// starts. So: listen first, then give MuPDF its WASM, then load MuPDF.

import { engineStarted } from "./worker-boot.ts";
import "../env/wasm-setup.ts";
import { createLocalEngine } from "./local.ts";

engineStarted(createLocalEngine());
