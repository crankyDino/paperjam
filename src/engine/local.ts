// The in-process Engine: a document store plus the op registry. The worker
// serves exactly this object; tests call it directly.

import * as mupdf from "mupdf";
import type { DocId, DocInfo, Engine, OpName, OpRequest, OpResult, RenderedPage } from "../contracts.ts";
import { browserDecoder, browserWebpEncoder } from "./browser-codec.ts";
import { imageToPdf, sniffImage, type ImageDecoder } from "./images.ts";
import { crop } from "./ops/crop.ts";
import { exportImages, type WebpEncoder } from "./ops/export.ts";
import { scrub } from "./ops/scrub.ts";
import { hasLayers, looksLikePdf, openPdf, renderPage, withPage } from "./core.ts";
import { EngineError } from "./errors.ts";
import { compress } from "./ops/compress.ts";
import { decrypt, encrypt } from "./ops/crypt.ts";
import { merge, split } from "./ops/pages.ts";
import { rasterise } from "./ops/rasterise.ts";
import { redact } from "./ops/redact.ts";
import type { Op } from "./ops/types.ts";

const OPS: Partial<Record<OpName, Op<never>>> = {
  redact: redact as Op<never>,
  rasterise: rasterise as Op<never>,
  merge: merge as Op<never>,
  split: split as Op<never>,
  encrypt: encrypt as Op<never>,
  decrypt: decrypt as Op<never>,
  compress: compress as Op<never>,
  crop: crop as Op<never>,
  scrub: scrub as Op<never>,
};

interface StoredDoc {
  bytes: Uint8Array;
  info: DocInfo;
  /** The image this document was made from (SPEC-IMAGES §2). Released with the document. */
  original?: Uint8Array;
  /** Opened lazily for rendering; ops always open their own copy. */
  view?: mupdf.PDFDocument;
}

/** Random, content-free IDs: safe to log (SPEC §8.4). */
function newId(): DocId {
  const b = new Uint8Array(6);
  crypto.getRandomValues(b);
  return "d" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

function probe(id: DocId, bytes: Uint8Array, source: DocInfo["source"] = "pdf"): DocInfo {
  if (!looksLikePdf(bytes)) throw new EngineError("E_NOT_PDF");
  let doc: mupdf.PDFDocument;
  try {
    doc = new mupdf.PDFDocument(bytes);
  } catch (cause) {
    throw new EngineError("E_PDF_CORRUPT", { msg: "open failed", cause });
  }
  try {
    if (doc.needsPassword()) {
      return { id, pages: 0, needsPassword: true, hasLayers: false, sizeBytes: bytes.length, source };
    }
    let pages: number;
    try {
      pages = doc.countPages();
    } catch (cause) {
      throw new EngineError("E_PDF_CORRUPT", { msg: "page tree unreadable", cause });
    }
    if (pages < 1) throw new EngineError("E_PDF_CORRUPT", { msg: "no pages" });
    return { id, pages, needsPassword: false, hasLayers: hasLayers(doc), sizeBytes: bytes.length, source };
  } finally {
    doc.destroy();
  }
}

export interface LocalEngineOptions {
  /** WebP/AVIF decoder. Default: the browser's, when there is one. */
  decode?: ImageDecoder;
  /** WebP encoder. Default: the browser's, when there is one. */
  encodeWebp?: WebpEncoder;
}

export function createLocalEngine(opts: LocalEngineOptions = {}): Engine {
  const decode = opts.decode ?? browserDecoder();
  const encodeWebp = opts.encodeWebp ?? browserWebpEncoder();
  const docs = new Map<DocId, StoredDoc>();

  const get = (id: DocId): StoredDoc => {
    const d = docs.get(id);
    if (!d) throw new EngineError("E_UNEXPECTED", { msg: "unknown document" });
    return d;
  };

  const put = (bytes: Uint8Array, source: DocInfo["source"] = "pdf", original?: Uint8Array): DocInfo => {
    const id = newId();
    const info = probe(id, bytes, source);
    docs.set(id, { bytes, info, original });
    return info;
  };

  return {
    async ping() {
      return { engine_version: __ENGINE_VERSION__ };
    },

    async load(bytes, options = {}) {
      const isPdf = looksLikePdf(bytes);
      const isImage = !isPdf && sniffImage(bytes) !== null;
      if (options.accept === "image" && !isImage) throw new EngineError("E_UNSUPPORTED_FORMAT", { msg: "not an image" });
      if (options.accept === "pdf" && isImage) throw new EngineError("E_UNSUPPORTED_FORMAT", { msg: "image given in PDF mode" });
      if (!isImage) return put(bytes);
      const pdf = await imageToPdf(bytes, options.layout ?? {}, decode);
      return put(pdf, "image", bytes);
    },

    async run<O>(req: OpRequest<O>, onProgress?: (p: number) => void): Promise<OpResult> {
      const op = OPS[req.op];
      if (!op) throw new EngineError("E_UNEXPECTED", { op: req.op, msg: "op not implemented" });
      if (req.inputs.length === 0) throw new EngineError("E_NO_SELECTION", { op: req.op });
      const inputs = req.inputs.map((id) => get(id).bytes);
      try {
        const originals = req.inputs.map((id) => get(id).original);
        const { outputs, report } = op(inputs, req.options as never, { progress: (p) => onProgress?.(p), originals });
        // Merged pages are a real PDF now; anything else made from images is still image-sourced.
        const source = req.op !== "merge" && req.inputs.every((id) => get(id).info.source === "image") ? "image" : "pdf";
        return { outputs: outputs.map((b) => put(b, source).id), report };
      } catch (e) {
        if (e instanceof EngineError) throw e;
        if (e instanceof RangeError || /out of memory/i.test(String(e))) {
          throw new EngineError("E_OUT_OF_MEMORY", { op: req.op, cause: e });
        }
        throw new EngineError("E_UNEXPECTED", { op: req.op, msg: "op failed", cause: e });
      }
    },

    async read(id) {
      return get(id).bytes.slice();
    },

    async info(id) {
      return get(id).info;
    },

    async render(id, pageIndex, scale): Promise<RenderedPage> {
      const d = get(id);
      d.view ??= openPdf(d.bytes);
      if (pageIndex < 0 || pageIndex >= d.info.pages) throw new EngineError("E_UNEXPECTED", { msg: "page out of range" });
      return withPage(d.view, pageIndex, (page) => renderPage(page, scale));
    },

    async exportImages(id, options) {
      try {
        return await exportImages(get(id).bytes, options, encodeWebp);
      } catch (e) {
        if (e instanceof EngineError) throw e;
        throw new EngineError("E_UNEXPECTED", { msg: "export failed", cause: e });
      }
    },

    async release(id) {
      const d = docs.get(id);
      d?.view?.destroy();
      docs.delete(id);
    },
  };
}
