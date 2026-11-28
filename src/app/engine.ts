// The app's single Engine: the worker client behind the router (which logs
// every call and turns failures into AppErrors).

import type { AppError, Engine } from "../contracts.ts";
import { createRouter } from "../router.ts";
import { createEngineClient, type WorkerLike } from "../rpc.ts";
import workerSource from "virtual:engine-worker";
import { logger } from "./state/logs.svelte.ts";

let crashHandler: (e: AppError) => void = () => {};

/** Called when the worker dies; documents must be re-opened. */
export function onEngineCrash(fn: (e: AppError) => void): void {
  crashHandler = fn;
}

let current: Worker | null = null;
// A classic worker from a blob: URL is the one kind every browser starts
// from a file:// page (pre-build check C5).
const workerUrl = URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));

const client = createEngineClient(() => (current = new Worker(workerUrl)) as unknown as WorkerLike, {
  onCrash: (e) => {
    logger.error({ code: e.code });
    crashHandler(e);
  },
});

export const engine: Engine = createRouter({ local: client, logger });

/** Test hook (e2e builds only): make the worker throw an uncaught error. */
export function crashEngineForTests(): void {
  current?.postMessage({ id: -1, method: "__crash", args: [] });
}
