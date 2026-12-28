// Loaded documents (SPEC §7.2): IDs and page counts only, never bytes.

import type { DocId, Rect } from "../../contracts.ts";
import { app, type Mode } from "./mode.svelte.ts";

export type DocStatus = "ready" | "locked" | "lost";

export interface DocEntry {
  id: DocId;
  name: string;
  pages: number;
  hasLayers: boolean;
  status: DocStatus;
  /** The toolkit it was opened in. A mode shows only its own files. */
  mode: Mode;
}

/** One tile in the page grid: a page of a loaded doc, in merge order. */
export interface GridPage {
  key: string;
  docId: DocId;
  page: number;
  rotate: 0 | 90 | 180 | 270;
}

export const docs: DocEntry[] = $state([]);

/** The open files of the mode on screen. */
export const modeDocs = (): DocEntry[] => docs.filter((d) => d.mode === app.mode);
export const modeOf = (id: DocId): Mode | undefined => docs.find((d) => d.id === id)?.mode;
export const ui = $state({ activeId: null as DocId | null });
export const grid: GridPage[] = $state([]);

/** Redaction boxes per doc, page space. Coordinates are never logged. */
export const boxes: Record<DocId, Record<number, Rect[]>> = $state({});
/** Crop box per page of a doc (one box per page), page space. Image mode. */
export const crops: Record<DocId, Record<number, Rect>> = $state({});
export const cropCount = (docId: DocId): number => Object.keys(crops[docId] ?? {}).length;

/** Image mode: whether each open image goes into the download (the ticks in
 *  the Files list and the Pages panel, which both read and write this one
 *  map). It only filters what is saved: every image is still processed.
 *  Not the "selected" (active) file, `ui.activeId`. True when an image opens. */
export const includeInDownload: Record<DocId, boolean> = $state({});

/** "Select all" / "Deselect all": tick or untick every open image. */
export function setIncludeInDownload(value: boolean): void {
  for (const d of docs) if (d.mode === "image") includeInDownload[d.id] = value;
}

/** "Show matches" (E_REDACT_LEAK, SPEC §8.3): where redacted text still
 *  appears, to point at it and let the user add real boxes over it. Cleared
 *  once a box covers the spot, or a new job runs. */
export const matchHighlights: { docId: DocId | null; rectsByPage: Record<number, Rect[]> } = $state({ docId: null, rectsByPage: {} });

export function clearMatchHighlights(): void {
  matchHighlights.docId = null;
  matchHighlights.rectsByPage = {};
}

/** Redacted preview of a doc (boxes applied), shown instead of the original. */
export const previews: Record<DocId, { id: DocId; applied: number; burned: Record<number, number> }> = $state({});

/** File handles for one-click re-open after a worker crash. Not reactive,
 *  and holds references, not bytes. */
export const files = new Map<DocId, File>();

export function activeDoc(): DocEntry | undefined {
  return docs.find((d) => d.id === ui.activeId && d.mode === app.mode);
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
