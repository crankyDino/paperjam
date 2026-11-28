declare module "virtual:mupdf-wasm" {
  const gzipBase64: string;
  export default gzipBase64;
}

/** package.json version, injected at build time. */
declare const __APP_VERSION__: string;
/** mupdf package version, injected at build time. */
declare const __ENGINE_VERSION__: string;

declare module "virtual:engine-worker" {
  /** The engine worker, as classic-script source. */
  const source: string;
  export default source;
}
