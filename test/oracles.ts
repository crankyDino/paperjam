// Independent checks on output bytes, using tools other than the code under
// test: poppler (a different PDF engine than MuPDF), qpdf and unzip.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function hasTool(name: string): boolean {
  return spawnSync("sh", ["-c", `command -v ${name}`]).status === 0;
}

export const tools = {
  pdftotext: hasTool("pdftotext"),
  pdfinfo: hasTool("pdfinfo"),
  qpdf: hasTool("qpdf"),
  unzip: hasTool("unzip"),
  pdfimages: hasTool("pdfimages"),
};

/** In CI every oracle must be present, so tests never silently skip. */
if (process.env.CI) {
  const missing = Object.entries(tools).filter(([, ok]) => !ok).map(([n]) => n);
  if (missing.length) throw new Error(`CI is missing test tools: ${missing.join(", ")}`);
}

/** Run `fn` with `bytes` written to a temporary file. */
export function withTempFile<T>(bytes: Uint8Array, ext: string, fn: (path: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "paperjam-"));
  const path = join(dir, `file${ext}`);
  try {
    writeFileSync(path, bytes);
    return fn(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function run(cmd: string, args: string[]): { status: number; out: string } {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  return { status: r.status ?? -1, out: (r.stdout ?? "") + (r.stderr ?? "") };
}

/** Text as poppler sees it. `page` is 1-based; omit for the whole file. */
export function popplerText(bytes: Uint8Array, page?: number, password?: string): string {
  return withTempFile(bytes, ".pdf", (p) => {
    const args = ["-q"];
    if (page) args.push("-f", String(page), "-l", String(page));
    if (password) args.push("-upw", password);
    return execFileSync("pdftotext", [...args, p, "-"], { encoding: "utf8" });
  });
}

/** poppler's pdfinfo output (includes encryption details). */
export function pdfinfo(bytes: Uint8Array, password?: string): string {
  return withTempFile(bytes, ".pdf", (p) => run("pdfinfo", password ? ["-upw", password, p] : [p]).out);
}

/** Page count as poppler sees it. */
export function popplerPageCount(bytes: Uint8Array, password?: string): number {
  const m = /^Pages:\s+(\d+)/m.exec(pdfinfo(bytes, password));
  if (!m) throw new Error("pdfinfo could not read the file");
  return Number(m[1]);
}

/** Fails the test if qpdf finds structural problems. No-op without qpdf. */
export function assertValidPdf(bytes: Uint8Array, password?: string): void {
  if (!tools.qpdf) return;
  withTempFile(bytes, ".pdf", (p) => {
    const r = run("qpdf", [...(password ? [`--password=${password}`] : []), "--check", p]);
    // qpdf exits 0 (ok) or 3 (warnings only).
    if (r.status !== 0 && r.status !== 3) throw new Error(`qpdf --check failed:\n${r.out}`);
  });
}

/** `unzip -Z1` (file names) and `unzip -t` (integrity) results. */
export function unzipList(bytes: Uint8Array): { names: string[]; ok: boolean } {
  return withTempFile(bytes, ".zip", (p) => {
    const list = run("unzip", ["-Z1", p]);
    const test = run("unzip", ["-tq", p]);
    return { names: list.out.split("\n").filter(Boolean), ok: test.status === 0 };
  });
}

/** Extract one entry of a zip to bytes. */
export function unzipEntry(bytes: Uint8Array, name: string): Uint8Array {
  return withTempFile(bytes, ".zip", (p) => new Uint8Array(execFileSync("unzip", ["-p", p, name])));
}

export interface ImageListing {
  page: number;
  type: string;
  width: number;
  height: number;
  enc: string;
  xppi: number;
  yppi: number;
}

/** `pdfimages -list`: every image placement with its effective resolution. */
export function pdfImages(bytes: Uint8Array): ImageListing[] {
  return withTempFile(bytes, ".pdf", (p) => {
    const stdout = spawnSync("pdfimages", ["-list", p], { encoding: "utf8" }).stdout;
    const lines = stdout.split("\n").slice(2).filter((l) => l.trim());
    return lines.map((l) => {
      const c = l.trim().split(/\s+/);
      return { page: +c[0]!, type: c[2]!, width: +c[3]!, height: +c[4]!, enc: c[8]!, xppi: +c[12]!, yppi: +c[13]! };
    });
  });
}
