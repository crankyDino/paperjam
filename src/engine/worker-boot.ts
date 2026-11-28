// Imported FIRST by the worker entry: starts listening before MuPDF loads, so
// no message is lost while the WASM initialises. Calls wait for the engine;
// if start-up fails, they get E_WASM_INIT.

import type { Engine } from "../contracts.ts";
import type { PortLike } from "../protocol.ts";
import { serveEngine } from "./worker.ts";

let resolve!: (e: Engine) => void;
let reject!: (e: unknown) => void;
const engine = new Promise<Engine>((res, rej) => {
  resolve = res;
  reject = rej;
});

serveEngine(self as unknown as PortLike, engine);

/** The classic-script wrapper (build/plugins.ts) calls this if module
 *  evaluation throws, e.g. WebAssembly is unavailable. */
(globalThis as Record<string, unknown>).__engineBootFailed = (e: unknown) => reject(e);

export function engineStarted(e: Engine): void {
  resolve(e);
}
