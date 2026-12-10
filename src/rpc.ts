// Typed Engine client: the main thread's view of the worker. Bytes are moved
// with transferable ArrayBuffers, never copied (SPEC §5.2).

import type { Engine, OpRequest } from "./contracts.ts";
import type { AppError } from "./contracts.ts";
import { appError } from "./errors.ts";
import type { CallMessage, Method, PortLike, ReplyMessage, SerializedEngineError } from "./protocol.ts";

export interface WorkerLike extends PortLike {
  terminate(): void;
  addEventListener(type: "message", listener: (e: MessageEvent) => void): void;
  addEventListener(type: "error" | "messageerror", listener: (e: Event) => void): void;
}

export interface EngineClient extends Engine {
  dispose(): void;
}

export interface ClientOptions {
  /** The worker died. In-flight calls were rejected with E_WORKER_CRASH and a
   *  fresh worker started; documents must be re-opened (their IDs are gone). */
  onCrash?: (e: AppError) => void;
  /** Restarts allowed without a successful reply in between. Default 3. */
  maxRestarts?: number;
}

interface Pending {
  resolve(v: unknown): void;
  reject(e: unknown): void;
  onProgress?: (p: number) => void;
}

/** Rebuild a worker-side EngineError as a user-facing AppError. */
export function fromWire(s: SerializedEngineError): AppError {
  return appError(s.code, { op: s.op, cause: s.cause });
}

/** Move a Uint8Array's buffer if it owns all of it; otherwise copy first. */
function ownedBuffer(bytes: Uint8Array): Uint8Array {
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
}

export function createEngineClient(spawn: () => WorkerLike, opts: ClientOptions = {}): EngineClient {
  const pending = new Map<number, Pending>();
  let nextId = 1;
  let disposed = false;
  /** Crashed too often: stop restarting, fail every call. */
  let dead = false;
  let restarts = 0;
  const maxRestarts = opts.maxRestarts ?? 3;
  let worker = start();

  function start(): WorkerLike {
    const w = spawn();
    w.addEventListener("message", (e: MessageEvent) => {
      if (w !== worker) return;
      const m = e.data as ReplyMessage;
      const p = pending.get(m.id);
      if (!p) return;
      if (m.kind === "progress") return p.onProgress?.(m.value);
      pending.delete(m.id);
      restarts = 0; // it works again
      if (m.kind === "ok") p.resolve(m.value);
      else p.reject(fromWire(m.error));
    });
    const onDeath = () => {
      if (w === worker && !disposed) crashed();
    };
    w.addEventListener("error", onDeath);
    w.addEventListener("messageerror", onDeath);
    w.start?.();
    return w;
  }

  function failAll(code: "E_WORKER_CRASH") {
    for (const p of pending.values()) p.reject(appError(code));
    pending.clear();
  }

  function crashed() {
    const old = worker;
    old.terminate();
    failAll("E_WORKER_CRASH");
    if (restarts >= maxRestarts) dead = true;
    else {
      restarts++;
      worker = start();
    }
    opts.onCrash?.(appError("E_WORKER_CRASH"));
  }

  function call<T>(method: Method, args: unknown[], transfer: Transferable[] = [], onProgress?: (p: number) => void): Promise<T> {
    if (disposed || dead) return Promise.reject(appError("E_WORKER_CRASH"));
    const id = nextId++;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject, onProgress });
      worker.postMessage({ id, method, args } satisfies CallMessage, transfer);
    });
  }

  return {
    ping: () => call("ping", []),
    load(bytes, options) {
      const owned = ownedBuffer(bytes);
      return call("load", [owned, options], [owned.buffer as ArrayBuffer]);
    },
    run<O>(req: OpRequest<O>, onProgress?: (p: number) => void) {
      return call("run", [req], [], onProgress);
    },
    read: (id) => call("read", [id]),
    info: (id) => call("info", [id]),
    render: (id, page, scale) => call("render", [id, page, scale]),
    exportImages: (id, options) => call("exportImages", [id, options]),
    release: (id) => call("release", [id]),
    dispose() {
      disposed = true;
      worker.terminate();
      failAll("E_WORKER_CRASH");
    },
  };
}
