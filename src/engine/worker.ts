// Worker-side message handler: runs Engine calls and posts results back.
// Errors are serialised (code + allowlisted fields), never thrown across.

import type { Engine } from "../contracts.ts";
import type { CallMessage, PortLike, ReplyMessage, SerializedEngineError } from "../protocol.ts";
import { transferablesOf } from "../protocol.ts";
import { EngineError } from "./errors.ts";

function serializeCause(e: unknown) {
  if (e instanceof Error) return { name: e.name, message: e.message, stack: e.stack };
  return { name: "Error", message: String(e) };
}

export function serializeError(e: unknown): SerializedEngineError {
  if (e instanceof EngineError) {
    return { code: e.code, op: e.op, msg: e.message, cause: e.cause === undefined ? undefined : serializeCause(e.cause) };
  }
  return { code: "E_UNEXPECTED", msg: "uncaught", cause: serializeCause(e) };
}

export function serveEngine(port: PortLike, engine: Engine | Promise<Engine>): void {
  const ready = Promise.resolve(engine).catch((cause) => {
    throw new EngineError("E_WASM_INIT", { msg: "engine failed to start", cause });
  });
  ready.catch(() => {}); // reported per call, not as an unhandled rejection
  const reply = (m: ReplyMessage, transfer: Transferable[] = []) => port.postMessage(m, transfer);

  port.addEventListener("message", async (e: MessageEvent) => {
    const { id, method, args } = e.data as CallMessage;
    if ((method as string) === "__crash" && import.meta.env.MODE === "e2e") {
      setTimeout(() => {
        throw new Error("simulated worker crash");
      });
      return;
    }
    try {
      const eng = await ready;
      const fn = eng[method] as (...a: unknown[]) => Promise<unknown>;
      if (typeof fn !== "function") throw new EngineError("E_UNEXPECTED", { msg: "unknown method" });
      const callArgs = method === "run" ? [args[0], (p: number) => reply({ id, kind: "progress", value: p })] : args;
      const value = await fn.apply(eng, callArgs);
      reply({ id, kind: "ok", value }, transferablesOf(value));
    } catch (err) {
      reply({ id, kind: "error", error: serializeError(err) });
    }
  });
  port.start?.();
}
