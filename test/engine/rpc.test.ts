// S2 seam: the typed worker client (src/rpc.ts) talking to the worker-side
// handler (src/engine/worker.ts) over a real MessageChannel, as in the browser.

import { MessageChannel } from "node:worker_threads";
import { describe, expect, test } from "vitest";
import { createLocalEngine } from "../../src/engine/local.ts";
import { serveEngine } from "../../src/engine/worker.ts";
import { createEngineClient, type WorkerLike } from "../../src/rpc.ts";
import { SECRET, boxesFor, fixtures } from "../fixtures.ts";
import { pngFixture } from "../image-fixtures.ts";
import { popplerText } from "../oracles.ts";
import { engineUnderTest } from "./harness.ts";

/** A "worker" whose other end is served in-process. */
function fakeWorker(): WorkerLike & { crash(kind?: "error" | "messageerror"): void } {
  const { port1, port2 } = new MessageChannel();
  serveEngine(port2 as unknown as Parameters<typeof serveEngine>[0], createLocalEngine());
  const w = port1 as unknown as EventTarget & WorkerLike;
  return Object.assign(w, {
    terminate: () => {
      port1.close();
      port2.close();
    },
    crash(kind: "error" | "messageerror" = "error") {
      w.dispatchEvent(new Event(kind));
    },
  });
}

const redactOpts = (bytes: Uint8Array) => ({ boxes: { 0: boxesFor(bytes, 0, SECRET) }, mode: "true" as const });

describe("engine client over MessageChannel", () => {
  test("redact round-trip gives the same bytes as the in-process engine", async () => {
    const bytes = fixtures.plain!();
    const client = createEngineClient(fakeWorker);
    const doc = await client.load(bytes.slice());
    const r = await client.run({ op: "redact", inputs: [doc.id], options: redactOpts(bytes) });
    const viaRpc = await client.read(r.outputs[0]!);

    const local = engineUnderTest();
    const d2 = await local.load(bytes.slice());
    const r2 = await local.run({ op: "redact", inputs: [d2.id], options: redactOpts(bytes) });
    expect(popplerText(viaRpc)).toBe(popplerText(await local.read(r2.outputs[0]!)));
    expect(popplerText(viaRpc)).not.toContain(SECRET);
    expect(r.report).toEqual(r2.report);
    client.dispose();
  });

  test("image load options and exportImages work across the worker boundary", async () => {
    const client = createEngineClient(fakeWorker);
    const png = pngFixture();
    const doc = await client.load(png.slice(), { accept: "image" });
    expect(doc.source).toBe("image");
    await expect(client.load(png.slice(), { accept: "pdf" })).rejects.toMatchObject({ code: "E_UNSUPPORTED_FORMAT" });
    const [img] = await client.exportImages(doc.id, { format: "png" });
    expect(img).toMatchObject({ page: 0, ext: "png", width: 40, height: 20 });
    expect(img!.bytes).toBeInstanceOf(Uint8Array);
    expect(img!.bytes.length).toBeGreaterThan(50);
    client.dispose();
  });

  test("load transfers the input buffer instead of copying it", async () => {
    const client = createEngineClient(fakeWorker);
    const bytes = fixtures.plain!();
    await client.load(bytes);
    expect(bytes.buffer.byteLength).toBe(0); // detached
    client.dispose();
  });

  test("render returns pixels across the boundary", async () => {
    const client = createEngineClient(fakeWorker);
    const doc = await client.load(fixtures.plain!());
    const page = await client.render(doc.id, 0, 1);
    expect([page.width, page.height]).toEqual([612, 792]);
    expect(page.rgba).toHaveLength(612 * 792 * 4);
    client.dispose();
  });

  test("engine errors arrive as AppErrors with the catalogue title and hint", async () => {
    const client = createEngineClient(fakeWorker);
    await expect(client.load(new TextEncoder().encode("not a pdf"))).rejects.toMatchObject({
      code: "E_NOT_PDF",
      title: "That file isn't a PDF",
      hint: "Check the file type, or export it to PDF first",
      severity: "error",
    });
    client.dispose();
  });

  test("progress events arrive in order and end at 1", async () => {
    const client = createEngineClient(fakeWorker);
    const bytes = fixtures.multiPage!();
    const doc = await client.load(bytes.slice());
    const seen: number[] = [];
    await client.run({ op: "rasterise", inputs: [doc.id], options: { dpi: 36 } }, (p) => seen.push(p));
    expect(seen.length).toBeGreaterThan(0);
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
    expect(seen.at(-1)).toBe(1);
    client.dispose();
  });
});

describe("startup", () => {
  test("ping reports the engine version once MuPDF is up", async () => {
    const client = createEngineClient(fakeWorker);
    expect(await client.ping()).toMatchObject({ engine_version: expect.stringMatching(/^\d+\.\d+/) });
    client.dispose();
  });

  test("an engine that fails to start answers every call with E_WASM_INIT", async () => {
    const client = createEngineClient(() => {
      const { port1, port2 } = new MessageChannel();
      serveEngine(port2 as unknown as Parameters<typeof serveEngine>[0], Promise.reject(new Error("no wasm")));
      return Object.assign(port1 as unknown as WorkerLike, { terminate: () => port1.close() });
    });
    await expect(client.ping()).rejects.toMatchObject({ code: "E_WASM_INIT", severity: "fatal" });
    client.dispose();
  });
});

describe("worker crash recovery", () => {
  test.each(["error", "messageerror"] as const)("a worker %s rejects in-flight calls with E_WORKER_CRASH, then a new worker serves", async (kind) => {
    const workers: ReturnType<typeof fakeWorker>[] = [];
    const crashes: unknown[] = [];
    const client = createEngineClient(() => {
      const w = fakeWorker();
      workers.push(w);
      return w;
    }, { onCrash: (e) => crashes.push(e) });

    const inFlight = client.load(fixtures.multiPage!());
    workers[0]!.crash(kind);
    await expect(inFlight).rejects.toMatchObject({ code: "E_WORKER_CRASH", actions: ["retry", "open-logs"] });
    expect(crashes).toHaveLength(1);
    expect(workers).toHaveLength(2);

    const doc = await client.load(fixtures.plain!());
    expect(doc.pages).toBe(1);
    client.dispose();
  });

  test("a worker that keeps crashing is not restarted forever", async () => {
    let spawned = 0;
    const crashes: unknown[] = [];
    const client = createEngineClient(() => {
      spawned++;
      const w = fakeWorker();
      queueMicrotask(() => w.crash());
      return w;
    }, { onCrash: (e) => crashes.push(e), maxRestarts: 3 });
    await new Promise((r) => setTimeout(r, 50));
    expect(spawned).toBe(4); // first start + 3 restarts
    expect(crashes).toHaveLength(4);
    await expect(client.load(fixtures.plain!())).rejects.toMatchObject({ code: "E_WORKER_CRASH" });
    client.dispose();
  });
});

