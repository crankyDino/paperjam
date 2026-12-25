// Must be imported before anything that imports "mupdf": MuPDF reads
// `$libmupdf_wasm_Module` while its module initialises. In the browser build
// the WASM is inlined (gzip + base64), so it never has to be fetched, which
// file:// and `connect-src 'none'` would both forbid.

import wasmGzB64 from "virtual:mupdf-wasm";

function fromBase64(b64: string): Uint8Array {
  const native = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array }).fromBase64;
  if (native) return native(b64);
  const s = atob(b64);
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u;
}

const gz = fromBase64(wasmGzB64);
// Stream the bytes directly, not via Blob.stream(): WebKit reads a Blob by
// loading an internal blob: URL, which fails ("NotReadableError: The I/O read
// operation failed.") inside a worker started from file://. A Response over a
// local stream is not a network request.
const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
  start(c) {
    c.enqueue(gz as Uint8Array<ArrayBuffer>);
    c.close();
  },
}).pipeThrough(new DecompressionStream("gzip"));
const wasmBinary = new Uint8Array(await new Response(stream).arrayBuffer());
(globalThis as Record<string, unknown>).$libmupdf_wasm_Module = { wasmBinary };
