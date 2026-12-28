// Image mode "include in download" checkboxes (SPEC-IMAGES §14): the shared
// `includeInDownload` map, its select/deselect-all helper, and how download()
// filters an Image-mode job's image files by it. The engine is faked.

import { beforeEach, describe, expect, test, vi } from "vitest";
import type { DocId, ExportedImage } from "../../src/contracts.ts";

const engineRuns: { op: string; inputs: DocId[] }[] = [];
let nextId = 1;

vi.mock("../../src/app/engine.ts", () => ({
  onEngineCrash: () => {},
  crashEngineForTests: () => {},
  engine: {
    load: async () => ({ id: `doc-${nextId++}`, pages: 1, hasLayers: false, needsPassword: false }),
    release: async () => {},
    run: async (req: { op: string; inputs: DocId[] }) => {
      engineRuns.push({ op: req.op, inputs: [...req.inputs] });
      return { outputs: req.inputs.map((id) => `${id}-out`), report: { checks: [{ id: "ok", pass: true }], stats: {}, warnings: [] } };
    },
    exportImages: async (id: DocId): Promise<ExportedImage[]> => [{ page: 0, bytes: new TextEncoder().encode(id), ext: "png", width: 1, height: 1 }],
    read: async (id: DocId) => new TextEncoder().encode(id),
  },
}));

const zipped: string[][] = [];
vi.mock("../../src/zip.ts", async (orig) => {
  const real = await orig<typeof import("../../src/zip.ts")>();
  return {
    ...real,
    zip: (entries: { name: string; bytes: Uint8Array }[]) => {
      zipped.push(entries.map((e) => e.name));
      return real.zip(entries);
    },
  };
});

// download() saves through a link click: record what would be saved.
const saved: string[] = [];
vi.stubGlobal("document", {
  createElement: () => {
    const a = { href: "", download: "", click: () => saved.push(a.download), remove: () => {} };
    return a;
  },
  body: { appendChild: () => {} },
  getElementById: () => null,
  querySelector: () => null,
});
URL.createObjectURL = () => "blob:x";
URL.revokeObjectURL = () => {};

const { docs, includeInDownload, setIncludeInDownload } = await import("../../src/app/state/docs.svelte.ts");
const { app } = await import("../../src/app/state/mode.svelte.ts");
const { job, pipeline, setMode } = await import("../../src/app/state/pipeline.svelte.ts");
const { toasts } = await import("../../src/app/state/toasts.svelte.ts");
const actions = await import("../../src/app/actions.svelte.ts");

const img = (name: string) => new File([new Uint8Array([1, 2, 3])], name, { type: "image/jpeg" });

async function openImages(...names: string[]): Promise<DocId[]> {
  if (app.mode !== "image") setMode("image");
  const before = docs.length;
  await actions.openFiles(names.map(img));
  return docs.slice(before).map((d) => d.id);
}

beforeEach(() => {
  for (const d of [...docs]) actions.removeDoc(d.id);
  toasts.splice(0);
  engineRuns.length = 0;
  zipped.length = 0;
  saved.length = 0;
  job.result = null;
  if (app.mode !== "pdf") setMode("pdf");
});

describe("includeInDownload state", () => {
  test("defaults to true for every image opened", async () => {
    const ids = await openImages("a.jpg", "b.jpg");
    for (const id of ids) expect(includeInDownload[id]).toBe(true);
  });

  test("is removed with the doc", async () => {
    const [a, b] = await openImages("a.jpg", "b.jpg");
    actions.removeDoc(a!);
    expect(a! in includeInDownload).toBe(false);
    expect(includeInDownload[b!]).toBe(true);
  });

  test("select all / deselect all set every open image doc, and leave PDF docs alone", async () => {
    await actions.openFiles([new File([new Uint8Array([1])], "doc.pdf", { type: "application/pdf" })]);
    const pdfId = docs.at(-1)!.id;
    const ids = await openImages("a.jpg", "b.jpg", "c.jpg");
    includeInDownload[ids[1]!] = false;

    setIncludeInDownload(false);
    for (const id of ids) expect(includeInDownload[id]).toBe(false);
    setIncludeInDownload(true);
    for (const id of ids) expect(includeInDownload[id]).toBe(true);
    expect(pdfId in includeInDownload).toBe(false);
  });
});

describe("download filtering (Image mode image files)", () => {
  async function runCompress(ids: DocId[]) {
    pipeline.ops = ["compress"];
    await actions.runJob();
    expect(job.result?.sources).toEqual(ids);
  }

  test("every image is still processed; only included ones are zipped", async () => {
    const [a, b, c] = await openImages("a.jpg", "b.jpg", "c.jpg");
    includeInDownload[b!] = false;
    await runCompress([a!, b!, c!]);
    // Processing is untouched: b went through the engine too.
    expect(engineRuns.flatMap((r) => r.inputs)).toEqual([a, b, c]);
    expect(zipped).toEqual([["a-compressed.png", "c-compressed.png"]]);
    expect(saved).toEqual(["a-compressed.zip"]);
  });

  test("one included image downloads as a single file, not a zip", async () => {
    const [a, b] = await openImages("a.jpg", "b.jpg");
    includeInDownload[a!] = false;
    await runCompress([a!, b!]);
    expect(zipped).toEqual([]);
    expect(saved).toEqual(["b-compressed.png"]);
  });

  test("nothing included: E_NO_SELECTION, nothing saved", async () => {
    const ids = await openImages("a.jpg", "b.jpg");
    setIncludeInDownload(false);
    await runCompress(ids);
    expect(saved).toEqual([]);
    expect(zipped).toEqual([]);
    expect(toasts.map((t) => t.title)).toContain("Nothing selected");
    // Ticking one again and downloading works.
    includeInDownload[ids[0]!] = true;
    await actions.download();
    expect(saved).toEqual(["a-compressed.png"]);
  });

  test("Keep working on the output still opens every image", async () => {
    const [a, b] = await openImages("a.jpg", "b.jpg");
    includeInDownload[b!] = false;
    await runCompress([a!, b!]);
    const before = docs.length;
    await actions.continueWithOutput();
    expect(docs.slice(before).map((d) => d.name)).toEqual(["a-compressed.png", "b-compressed.png"]);
  });

  test("Merge to PDF ignores the checkboxes", async () => {
    const [a, b] = await openImages("a.jpg", "b.jpg");
    setIncludeInDownload(false);
    pipeline.ops = ["merge"];
    await actions.runJob();
    expect(job.result?.kind).toBe("pdf");
    expect(engineRuns.at(-1)!.inputs).toEqual([a, b]);
    expect(saved).toHaveLength(1);
  });
});
