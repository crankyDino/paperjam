// Image codecs the browser provides (SPEC-IMAGES §9): decode WebP and AVIF,
// encode WebP. Feature-detected, so the same engine runs in Node (tests)
// where they are absent.

import type { DecodedImage, ImageDecoder } from "./images.ts";
import type { WebpEncoder } from "./ops/export.ts";

export function browserDecoder(): ImageDecoder | undefined {
  if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas === "undefined") return undefined;
  return async (bytes): Promise<DecodedImage> => {
    const bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]));
    try {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no 2d context");
      ctx.drawImage(bitmap, 0, 0);
      const data = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
      return { width: bitmap.width, height: bitmap.height, rgba: data.data };
    } finally {
      bitmap.close();
    }
  };
}

export function browserWebpEncoder(): WebpEncoder | undefined {
  if (typeof OffscreenCanvas === "undefined") return undefined;
  return async (rgba, width, height, quality) => {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no 2d context");
    ctx.putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
    const blob = await canvas.convertToBlob({ type: "image/webp", quality });
    return new Uint8Array(await blob.arrayBuffer());
  };
}
