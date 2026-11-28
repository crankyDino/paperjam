// Typed Engine client: the main thread's view of the worker. Bytes are moved
// with transferable ArrayBuffers, never copied (SPEC §5.2).

import type { Engine, OpRequest } from "./contracts.ts";
import { EngineError } from "./engine/errors.ts";
import type { CallMessage, Method, PortLike, ReplyMessage, SerializedEngineError } from "./protocol.ts";

export interface WorkerLike extends PortLike {
  terminate(): void;
  addEventListener(type: "message", listener: (e: MessageEvent) => void): void;
  addEventListener(type: "error" | "messageerror", listener: (e: Event) => void): void;
}

export interface EngineClient extends Engine {
  dispose(): void;
}

interface Pending {
  resolve(v: unknown): void;
  reject(e: unknown): void;
  onProgress?: (p: number) => void;
}

export function toEngineError(s: SerializedEngineError): EngineError {
  const e = new EngineError(s.code, { op: s.op, msg: s.msg });
  if (s.cause) (e as { cause?: unknown }).cause = s.cause;
  return e;
}

/** Move a Uint8Array's buffer if it owns all of it; otherwise copy first. */
function ownedBuffer(bytes: Uint8Array): Uint8Array {
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
}

export function createEngineClient(spawn: () => WorkerLike): EngineClient {
  const worker = spawn();
  const pending = new Map<number, Pending>();
  let nextId = 1;

  worker.addEventListener("message", (e: MessageEvent) => {
    const m = e.data as ReplyMessage;
    const p = pending.get(m.id);
    if (!p) return;
    if (m.kind === "progress") return p.onProgress?.(m.value);
    pending.delete(m.id);
    if (m.kind === "ok") p.resolve(m.value);
    else p.reject(toEngineError(m.error));
  });
  worker.start?.();

  function call<T>(method: Method, args: unknown[], transfer: Transferable[] = [], onProgress?: (p: number) => void): Promise<T> {
    const id = nextId++;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject, onProgress });
      worker.postMessage({ id, method, args } satisfies CallMessage, transfer);
    });
  }

  return {
    load(bytes) {
      const owned = ownedBuffer(bytes);
      return call("load", [owned], [owned.buffer as ArrayBuffer]);
    },
    run<O>(req: OpRequest<O>, onProgress?: (p: number) => void) {
      return call("run", [req], [], onProgress);
    },
    read: (id) => call("read", [id]),
    info: (id) => call("info", [id]),
    render: (id, page, scale) => call("render", [id, page, scale]),
    release: (id) => call("release", [id]),
    dispose() {
      worker.terminate();
      for (const p of pending.values()) p.reject(new EngineError("E_WORKER_CRASH", { msg: "disposed" }));
      pending.clear();
    },
  };
}
