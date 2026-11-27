import { describe, expect, test, beforeAll } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PasswordRequiredError, RedactionSession, verify } from "../src/engine.ts";
import type { Rect } from "../src/types.ts";
import * as mupdf from "mupdf";
import { SECRET, boxesFor, fixtures, mupdfText, rawDecompressed } from "./fixtures.ts";

const OUT_DIR = join(import.meta.dir, "out");
beforeAll(() => mkdirSync(OUT_DIR, { recursive: true }));

const hasPdftotext = Bun.which("pdftotext") !== null;

/** Independent check with poppler, a different PDF engine than MuPDF. */
function popplerText(path: string): string {
  const r = Bun.spawnSync(["pdftotext", "-q", path, "-"]);
  return r.stdout.toString();
}

interface RunResult {
  out: Uint8Array;
  path: string;
  report: ReturnType<typeof verify>;
  session: RedactionSession;
}

function redact(
  name: string,
  bytes: Uint8Array,
  boxes: Map<number, Rect[]>,
  mode: "true" | "flatten" = "true",
  password?: string,
): RunResult {
  const session = RedactionSession.open(bytes, password);
  const redactedStrings: string[] = [];
  for (const [i, rects] of boxes) {
    redactedStrings.push(...session.textInside(i, rects));
    session.applyRedactions(i, rects);
  }
  const out = mode === "true" ? session.exportTrue() : session.exportFlatten(1.3, 0.7);
  const path = join(OUT_DIR, `${name}-${mode}.pdf`);
  writeFileSync(path, out);
  const report = verify({ output: out, mode, boxes, redactedStrings, expectedPageCount: session.pageCount });
  return { out, path, report, session };
}

function expectSecretGone(r: RunResult, secret = SECRET) {
  expect(mupdfText(r.out)).not.toContain(secret);
  expect(rawDecompressed(r.out)).not.toContain(secret);
  if (hasPdftotext) expect(popplerText(r.path)).not.toContain(secret);
}

function failedChecks(r: RunResult) {
  return r.report.checks.filter((c) => !c.ok);
}

describe("true redaction", () => {
  for (const name of ["plain", "rotated", "cropboxOffset", "formXObject"] as const) {
    test(`${name}: secret removed, rest of text kept`, () => {
      const bytes = fixtures[name]!();
      const boxes = boxesFor(bytes, 0, SECRET);
      expect(boxes.length).toBe(1);
      const r = redact(name, bytes, new Map([[0, boxes]]));
      expect(failedChecks(r)).toEqual([]);
      expectSecretGone(r);
      const text = mupdfText(r.out);
      expect(text).toContain("Public intro");
      expect(text).toContain("public outro");
      expect(text).toContain("Second line stays readable");
      if (hasPdftotext) expect(popplerText(r.path)).toContain("Second line stays readable");
    });
  }

  test("multi-page: untouched pages keep their text", () => {
    const bytes = fixtures.multiPage!();
    const r = redact("multiPage", bytes, new Map([[0, boxesFor(bytes, 0, SECRET)]]));
    expect(r.report.ok).toBe(true);
    expectSecretGone(r);
    expect(mupdfText(r.out)).toContain("Page two has no secret");
  });

  test("hidden data: metadata, bookmarks, attachments, JS, comments, links, form values all stripped", () => {
    const bytes = fixtures.hiddenData!();
    // Sanity: the fixture really does hide the secret in those places.
    expect(rawDecompressed(bytes).split(SECRET).length - 1).toBeGreaterThanOrEqual(8);
    const r = redact("hiddenData", bytes, new Map([[0, boxesFor(bytes, 0, SECRET)]]));
    expect(failedChecks(r)).toEqual([]);
    expectSecretGone(r);
    if (Bun.which("pdfinfo")) {
      const info = Bun.spawnSync(["pdfinfo", r.path]).stdout.toString();
      expect(info).not.toContain(SECRET);
    }
  });

  test("incremental save: older revisions are not carried over", () => {
    const bytes = fixtures.incremental!();
    expect(rawDecompressed(bytes)).toContain(`${SECRET}-OLD`); // fixture sanity
    const r = redact("incremental", bytes, new Map([[0, boxesFor(bytes, 0, SECRET)]]));
    expect(r.report.ok).toBe(true);
    expectSecretGone(r);
    expect(new TextDecoder("latin1").decode(r.out)).not.toContain(SECRET);
  });

  test("image: pixels under the box are destroyed, rest of image kept", () => {
    const bytes = fixtures.image!();
    // Image spans page x 100..300, y 292..392 at 1pt per pixel, so the grey
    // block (pixels x 20..90, y 30..70) sits at page x 120..190, y 322..362.
    const box: Rect = [115, 317, 195, 367];
    const r = redact("image", bytes, new Map([[0, [box]]]));
    expect(failedChecks(r)).toEqual([]);
    // Re-render output: the unredacted part of the image (right half) is still white,
    // and no grey (128) pixels from the secret block survive.
    const out = RedactionSession.open(r.out);
    const page = out.render(0, 1);
    // Count non-black pixels where the grey block was (outside the box: none expected
    // since the box covers the block with margin).
    let notBlack = 0;
    for (let y = 322; y < 362; y++) for (let x = 120; x < 190; x++) {
      if (page.rgba[(y * page.width + x) * 4]! > 40) notBlack++;
    }
    expect(notBlack).toBe(0);
    // And the image itself was redacted in place, not just painted over:
    // the image XObject's own pixels in that area must be black too.
    const doc = new mupdf.PDFDocument(r.out);
    const img = doc.loadImage(doc.findPage(0).get("Resources", "XObject").get("Im1"));
    const ipx = img.toPixmap();
    const ip = ipx.getPixels(), n = ipx.getNumberOfComponents(), stride = ipx.getStride();
    let grey = 0;
    for (let y = 0; y < ipx.getHeight(); y++) for (let x = 0; x < ipx.getWidth(); x++) {
      if (Math.abs(ip[y * stride + x * n]! - 128) < 10) grey++;
    }
    expect(grey).toBe(0);
    doc.destroy();
    const idx = (350 * page.width + 250) * 4; // inside the image, outside the box
    expect(page.rgba[idx]).toBeGreaterThan(240);
    out.destroy();
  });

  test("hidden layers are detected", () => {
    const s = RedactionSession.open(fixtures.hiddenLayer!());
    expect(s.hasHiddenLayers()).toBe(true);
    s.destroy();
    const p = RedactionSession.open(fixtures.plain!());
    expect(p.hasHiddenLayers()).toBe(false);
    p.destroy();
  });

  test("encrypted: needs password, output is decrypted and redacted", () => {
    const bytes = fixtures.encrypted!();
    expect(() => RedactionSession.open(bytes)).toThrow(PasswordRequiredError);
    expect(() => RedactionSession.open(bytes, "wrong")).toThrow(PasswordRequiredError);
    const r = redact("encrypted", bytes, new Map([[0, boxesFor(bytes, 0, SECRET, "pw")]]), "true", "pw");
    expect(r.report.ok).toBe(true);
    expectSecretGone(r);
  });

  test("warns when redacted text still appears elsewhere", () => {
    const bytes = fixtures.repeated!();
    const hits = boxesFor(bytes, 0, SECRET);
    expect(hits.length).toBe(2);
    // Redact only the first occurrence.
    const r = redact("repeated", bytes, new Map([[0, [hits[0]!]]]));
    expect(r.report.ok).toBe(true);
    expect(r.report.warnings.length).toBe(1);
    expect(r.report.warnings[0]).toContain(SECRET);
    // Redacting both: no warning.
    const r2 = redact("repeated-all", bytes, new Map([[0, hits]]));
    expect(r2.report.warnings).toEqual([]);
    expectSecretGone(r2);
  });
});

describe("verification catches failures", () => {
  test("unredacted export fails the under-box text check", () => {
    const bytes = fixtures.plain!();
    const boxes = boxesFor(bytes, 0, SECRET);
    const session = RedactionSession.open(bytes);
    const out = session.exportTrue(); // boxes never applied
    const report = verify({ output: out, mode: "true", boxes: new Map([[0, boxes]]), redactedStrings: [SECRET], expectedPageCount: 1 });
    expect(report.ok).toBe(false);
    const names = report.checks.filter((c) => !c.ok).map((c) => c.name);
    expect(names).toContain("No text left under any box");
    expect(names).toContain("Every box is solid black in the output");
    expect(report.warnings.length).toBe(1);
  });

  test("raw input with hidden data fails the metadata check", () => {
    const bytes = fixtures.hiddenData!();
    const report = verify({ output: bytes, mode: "true", boxes: new Map(), redactedStrings: [], expectedPageCount: 1 });
    expect(report.checks.find((c) => c.name.startsWith("Metadata"))!.ok).toBe(false);
  });
});

describe("flatten mode", () => {
  test("no text at all, boxes black, secret gone", () => {
    const bytes = fixtures.hiddenData!();
    const r = redact("hiddenData", bytes, new Map([[0, boxesFor(bytes, 0, SECRET)]]), "flatten");
    expect(failedChecks(r)).toEqual([]);
    expect(mupdfText(r.out).trim()).toBe("");
    expectSecretGone(r);
  });

  test("keeps page sizes of rotated and cropped pages", () => {
    for (const name of ["rotated", "cropboxOffset"] as const) {
      const bytes = fixtures[name]!();
      const r = redact(name, bytes, new Map([[0, boxesFor(bytes, 0, SECRET)]]), "flatten");
      expect(r.report.ok).toBe(true);
      const src = RedactionSession.open(bytes).render(0, 1);
      const out = RedactionSession.open(r.out).render(0, 1);
      expect([out.width, out.height]).toEqual([src.width, src.height]);
    }
  });
});
