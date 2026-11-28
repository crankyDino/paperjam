// Loaded documents (SPEC §7.2): IDs and page counts only, never bytes.

import type { DocId, Rect } from "../../contracts.ts";

export type DocStatus = "ready" | "locked" | "lost";

export interface DocEntry {
  id: DocId;
  name: string;
  pages: number;
  hasLayers: boolean;
  status: DocStatus;
}

/** One tile in the page grid: a page of a loaded doc, in merge order. */
export interface GridPage {
  key: string;
  docId: DocId;
  page: number;
  rotate: 0 | 90 | 180 | 270;
}

export const docs: DocEntry[] = $state([]);
export const ui = $state({ activeId: null as DocId | null, view: "redact" as "redact" | "pages" });
export const grid: GridPage[] = $state([]);

/** Redaction boxes per doc, page space. Coordinates are never logged. */
export const boxes: Record<DocId, Record<number, Rect[]>> = $state({});
/** Redacted preview of a doc (boxes applied), shown instead of the original. */
export const previews: Record<DocId, { id: DocId; applied: number; burned: Record<number, number> }> = $state({});

/** File handles for one-click re-open after a worker crash. Not reactive,
 *  and holds references, not bytes. */
export const files = new Map<DocId, File>();

export function activeDoc(): DocEntry | undefined {
  return docs.find((d) => d.id === ui.activeId);
}

export function addGridPages(doc: DocEntry): void {
  for (let page = 0; page < doc.pages; page++) grid.push({ key: `${doc.id}:${page}`, docId: doc.id, page, rotate: 0 });
}

export function removeGridPages(docId: DocId): void {
  for (let i = grid.length - 1; i >= 0; i--) if (grid[i]!.docId === docId) grid.splice(i, 1);
}

export function boxCount(docId: DocId): number {
  return Object.values(boxes[docId] ?? {}).reduce((n, r) => n + r.length, 0);
}
