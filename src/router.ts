// Decides where an op runs, and is the one place calls are logged and errors
// become AppErrors. Phase 2: always the local engine (a worker in the
// browser, in-process in tests). Phase 3 adds a `remote` target with the same
// Engine interface (SPEC-PHASE3 §1).

import type { DocId, Engine, OpResult } from "./contracts.ts";
import { toAppError } from "./errors.ts";
import type { Logger } from "./log.ts";
import { kb } from "./units.ts";

export interface Targets {
  local: Engine;
  logger?: Logger;
}


export function createRouter(targets: Targets): Engine {
  const { local, logger } = targets;

  const fail = (e: unknown, op?: Parameters<typeof toAppError>[1]): never => {
    const err = toAppError(e, op);
    const msg = e instanceof Error && e.name === "EngineError" ? e.message : undefined;
    logger?.error({
      code: err.code,
      op: err.op,
      msg: msg && msg !== err.code ? msg : undefined,
      stack: err.cause ? (err.cause.stack ?? `${err.cause.name}: ${err.cause.message}`) : undefined,
    });
    throw err;
  };

  const sizeKb = async (ids: DocId[]) => {
    let total = 0;
    for (const id of ids) total += (await local.info(id)).sizeBytes;
    return kb(total);
  };

  const logResult = async (op: string, inputs: DocId[], r: OpResult, ms: number) => {
    if (!logger) return;
    logger.event({ evt: "op.done", op, doc: r.outputs[0], in_kb: await sizeKb(inputs), out_kb: await sizeKb(r.outputs), ms });
    for (const c of r.report.checks) if (!c.pass) logger.warn({ evt: "check", op, check: c.id, pass: false });
    for (const w of r.report.warnings) logger.warn({ code: w.code, op });
  };

  return {
    async ping() {
      try {
        const r = await local.ping();
        logger?.event({ evt: "engine.ready", engine_version: r.engine_version });
        return r;
      } catch (e) {
        return fail(e);
      }
    },
    async load(bytes, options) {
      try {
        const info = await local.load(bytes, options);
        logger?.event({ evt: "file.loaded", doc: info.id, pages: info.pages, size_kb: kb(info.sizeBytes) });
        return info;
      } catch (e) {
        return fail(e);
      }
    },
    async run(req, onProgress) {
      logger?.event({ evt: "op.start", op: req.op, doc: req.inputs[0] });
      const t0 = performance.now();
      try {
        const r = await local.run(req, onProgress);
        await logResult(req.op, req.inputs, r, Math.round(performance.now() - t0));
        return r;
      } catch (e) {
        return fail(e, req.op);
      }
    },
    read: (id) => local.read(id).catch((e) => fail(e)),
    info: (id) => local.info(id).catch((e) => fail(e)),
    render: (id, page, scale) => local.render(id, page, scale).catch((e) => fail(e)),
    exportImages: (id, options) => local.exportImages(id, options).catch((e) => fail(e)),
    release: (id) => local.release(id).catch((e) => fail(e)),
  };
}
