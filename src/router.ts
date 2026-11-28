// Decides where an op runs. Phase 2: always the local engine (a worker in the
// browser, in-process in tests). Phase 3 adds a `remote` target with the same
// Engine interface (SPEC-PHASE3 §1).

import type { Engine } from "./contracts.ts";

export interface Targets {
  local: Engine;
}

export function createRouter(targets: Targets): Engine {
  const { local } = targets;
  return {
    load: (bytes) => local.load(bytes),
    run: (req, onProgress) => local.run(req, onProgress),
    read: (id) => local.read(id),
    info: (id) => local.info(id),
    render: (id, page, scale) => local.render(id, page, scale),
    release: (id) => local.release(id),
  };
}
