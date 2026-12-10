// Messages between the engine client (main thread) and the worker.

import type { Engine, ErrorCode, OpName, SerializedCause } from "./contracts.ts";

export type Method = keyof Engine;

export interface CallMessage {
  id: number;
  method: Method;
  args: unknown[];
}

export interface SerializedEngineError {
  code: ErrorCode;
  op?: OpName;
  msg: string;
  cause?: SerializedCause;
}

export type ReplyMessage =
  | { id: number; kind: "ok"; value: unknown }
  | { id: number; kind: "error"; error: SerializedEngineError }
  | { id: number; kind: "progress"; value: number };

/** The bit of MessagePort / Worker / DedicatedWorkerGlobalScope both sides use. */
export interface PortLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (e: MessageEvent) => void): void;
  start?(): void;
}

/** Buffers in `value` that can be moved instead of copied. */
export function transferablesOf(value: unknown): Transferable[] {
  if (Array.isArray(value)) return value.flatMap((v) => (v && typeof v === "object" && "bytes" in v ? transferablesOf((v as { bytes: unknown }).bytes) : []));
  if (value instanceof Uint8Array || value instanceof Uint8ClampedArray) return [value.buffer as ArrayBuffer];
  if (value && typeof value === "object" && "rgba" in value) return transferablesOf((value as { rgba: unknown }).rgba);
  return [];
}
