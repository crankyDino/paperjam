import "./styles.css";

// MuPDF reads its WASM bytes while its module initialises, so the setup must
// finish before anything imports "mupdf". Static sibling imports don't
// guarantee that once top-level await is involved; sequential dynamic
// imports do.
await import("./env/wasm-setup.ts");
await import("./app.ts");
