/** [x0, y0, x1, y1] in page space (points, top-left origin, rotation applied). */
export type Rect = [number, number, number, number];

export interface RenderedPage {
  width: number;
  height: number;
  /** Opaque RGBA pixels, row-major, width * height * 4 bytes. */
  rgba: Uint8ClampedArray;
  /** Scale used: 1 page point = `scale` pixels. */
  scale: number;
  /** Pixel coordinates of the pixmap's top-left corner (page * scale space). */
  originX: number;
  originY: number;
}

export interface Box {
  rect: Rect;
  /** Already applied to the document (irreversible). */
  burned: boolean;
}

export type ExportMode = "true" | "flatten";

export interface VerifyCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface VerifyReport {
  ok: boolean;
  checks: VerifyCheck[];
  warnings: string[];
}
