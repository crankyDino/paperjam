// Types shared by the UI, the worker and (Phase 3) the server.
// Framework-free and runtime-free: no DOM, no MuPDF, no Svelte.

export type DocId = string;

export type OpName = "redact" | "compress" | "encrypt" | "decrypt" | "rasterise" | "merge" | "split";

/** [x0, y0, x1, y1] in page space (points, top-left origin, rotation applied). */
export type Rect = [number, number, number, number];

export interface OpRequest<O = unknown> {
  op: OpName;
  /** Bytes live in the engine; callers hold IDs only. */
  inputs: DocId[];
  options: O;
}

export interface Check {
  id: string;
  label: string;
  pass: boolean;
  detail?: string;
}

/** Something the user should know that doesn't fail the output. */
export interface ReportWarning {
  code: ErrorCode;
  detail: string;
}

export interface Report {
  checks: Check[];
  stats: Record<string, number | string>;
  warnings: ReportWarning[];
}

export interface OpResult {
  /** split yields many; others yield one. */
  outputs: DocId[];
  report: Report;
}

export interface DocInfo {
  id: DocId;
  /** 0 while the document is locked (needsPassword). */
  pages: number;
  /** Encrypted with a user password: run `decrypt` before anything else. */
  needsPassword: boolean;
  /** Has optional-content layers, which may hide content (SPEC §6.1). */
  hasLayers: boolean;
  sizeBytes: number;
}

export interface RenderedPage {
  width: number;
  height: number;
  /** Opaque RGBA pixels, row-major, width * height * 4 bytes. */
  rgba: Uint8ClampedArray;
  /** 1 page point = `scale` pixels. */
  scale: number;
  /** Pixel coordinates of the pixmap's top-left corner (page * scale space). */
  originX: number;
  originY: number;
}

export interface Engine {
  /** Resolves once the engine is up. */
  ping(): Promise<{ engine_version: string }>;
  /** Take ownership of a PDF's bytes. The buffer may be transferred. */
  load(bytes: Uint8Array): Promise<DocInfo>;
  run<O>(req: OpRequest<O>, onProgress?: (p: number) => void): Promise<OpResult>;
  read(id: DocId): Promise<Uint8Array>;
  info(id: DocId): Promise<DocInfo>;
  render(id: DocId, pageIndex: number, scale: number): Promise<RenderedPage>;
  /** Free the document's memory. Its ID stops working. */
  release(id: DocId): Promise<void>;
}

// ---------------------------------------------------------------------------
// Op options
// ---------------------------------------------------------------------------

export interface RasteriseOptions {
  /** Default 150. */
  dpi?: number;
  /** Default "jpeg". */
  format?: "png" | "jpeg";
  /** 0..1, JPEG only. Default 0.85. */
  jpegQuality?: number;
  /** 0-based page indexes to rasterise; others are copied as they are. Default: all. */
  pages?: number[];
}

export interface RedactOptions {
  /** Boxes per 0-based page index, page space. */
  boxes: Record<number, Rect[]>;
  /** "true": remove content under boxes, keep the rest real.
   *  "flatten": also rasterise every page afterwards (no text survives). */
  mode: "true" | "flatten";
  flatten?: Omit<RasteriseOptions, "pages">;
}

export type Permission = "print" | "copy" | "modify" | "annotate";

export interface EncryptOptions {
  userPassword?: string;
  ownerPassword: string;
  /** Permissions granted to users without the owner password. Default: none. */
  permissions?: Permission[];
}

export interface DecryptOptions {
  password: string;
}

export interface CompressOptions {
  preset: "lossless" | "balanced" | "small";
  maxImageDpi?: number;
  /** 0..1 */
  jpegQuality?: number;
}

/** One page of the merged output, in order. */
export interface PageRef {
  /** Index into `OpRequest.inputs`. */
  input: number;
  /** 0-based page index in that input. */
  page: number;
  /** Extra clockwise rotation, added to the page's own. */
  rotate?: 0 | 90 | 180 | 270;
}

export interface MergeOptions {
  /** Default: every page of every input, in input order. */
  pages?: PageRef[];
}

export type SplitOptions =
  | { by: "ranges"; ranges: string }
  | { by: "every"; n: number }
  | { by: "page" };

// ---------------------------------------------------------------------------
// Errors (SPEC §8)
// ---------------------------------------------------------------------------

export const ERROR_CODES = [
  "E_NOT_PDF",
  "E_PDF_CORRUPT",
  "E_PASSWORD_REQUIRED",
  "E_PASSWORD_WRONG",
  "E_PERMISSION_DENIED",
  "E_OUT_OF_MEMORY",
  "E_WASM_INIT",
  "E_WORKER_CRASH",
  "E_VERIFY_FAILED",
  "E_REDACT_LEAK",
  "E_NO_SELECTION",
  "E_BAD_OPTIONS",
  "E_DOWNSAMPLE_UNSUPPORTED",
  "E_UNEXPECTED",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export type Severity = "info" | "warn" | "error" | "fatal";

export type ErrorAction =
  | "retry"
  | "enter-password"
  | "open-logs"
  | "reload"
  | "open-report"
  | "show-matches";

export interface SerializedCause {
  name: string;
  message: string;
  stack?: string;
}

export interface AppError {
  code: ErrorCode;
  severity: Severity;
  title: string;
  hint: string;
  actions: ErrorAction[];
  op?: OpName;
  /** Only logged in verbose mode. */
  cause?: SerializedCause;
}
