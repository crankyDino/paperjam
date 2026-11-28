// Encrypt / decrypt (SPEC §6.3). Always AES-256 (R6). Passwords exist only
// for the duration of the op and never reach the report.

import * as mupdf from "mupdf";
import type { Check, DecryptOptions, EncryptOptions, Permission } from "../../contracts.ts";
import { openPdf, save, withDoc } from "../core.ts";
import { EngineError } from "../errors.ts";
import { pageCountCheck } from "../verify/common.ts";
import type { Op } from "./types.ts";

// PDF permission bits (ISO 32000-2 Table 22), grouped the way users think.
const PERMISSION_BITS: Record<Permission, number> = {
  print: (1 << 2) | (1 << 11), // print + high-quality print
  modify: (1 << 3) | (1 << 10), // modify + assemble
  copy: (1 << 4) | (1 << 9), // copy + extract for accessibility
  annotate: (1 << 5) | (1 << 8), // annotate + fill forms
};
/** Bits 7–8 and 13–32 are reserved and must be 1. */
const RESERVED = ~0xf3f;

export function permissionValue(perms: Permission[] = []): number {
  return perms.reduce((p, k) => p | PERMISSION_BITS[k], RESERVED) | 0;
}

/** MuPDF's save options are a comma-separated string with no escaping. */
function optionSafe(pw: string, what: string): string {
  if (pw.includes(",")) throw new EngineError("E_BAD_OPTIONS", { op: "encrypt", msg: `${what} contains a comma` });
  return pw;
}

const isEncrypted = (doc: mupdf.PDFDocument) => !doc.getTrailer().get("Encrypt").isNull();

const AUTH_OWNER = 4;

export const encrypt: Op<EncryptOptions> = ([input], options, ctx) => {
  if (!options.ownerPassword) throw new EngineError("E_BAD_OPTIONS", { op: "encrypt", msg: "owner password required" });
  const owner = optionSafe(options.ownerPassword, "owner password");
  const user = options.userPassword ? optionSafe(options.userPassword, "user password") : "";

  const { out, pages } = withDoc(openPdf(input!), (doc) => {
    const opts = [
      "garbage=deduplicate",
      "compress",
      "encrypt=aes-256",
      `owner-password=${owner}`,
      ...(user ? [`user-password=${user}`] : []),
      `permissions=${permissionValue(options.permissions)}`,
    ].join(",");
    return { out: save(doc, opts), pages: doc.countPages() };
  });
  ctx.progress(0.6);

  const checks: Check[] = [];
  const reopened = new mupdf.PDFDocument(out);
  try {
    checks.push({
      id: "encrypted",
      label: "File is encrypted (AES-256)",
      pass: isEncrypted(reopened) && reopened.getTrailer().get("Encrypt", "V").asNumber() === 5,
    });
    if (user) {
      checks.push({ id: "locked", label: "Opening without the password fails", pass: reopened.needsPassword() });
      checks.push({ id: "user-password", label: "Opens with the user password", pass: reopened.authenticatePassword(user) !== 0 });
    }
  } finally {
    reopened.destroy();
  }
  checks.push(withDoc(openPdf(out, user || undefined), (d) => pageCountCheck(d, pages)));
  const ownerOk = withDoc(new mupdf.PDFDocument(out), (d) => (d.authenticatePassword(owner) & AUTH_OWNER) !== 0);
  checks.push({ id: "owner-password", label: "Opens with the owner password", pass: ownerOk });
  ctx.progress(1);

  return { outputs: [out], report: { checks, warnings: [], stats: { pages } } };
};

export const decrypt: Op<DecryptOptions> = ([input], options, ctx) => {
  const { out, pages } = withDoc(openPdf(input!, options.password), (doc) => {
    if (isEncrypted(doc)) {
      const auth = doc.authenticatePassword(options.password);
      if (auth === 0) throw new EngineError("E_PASSWORD_WRONG", { op: "decrypt", msg: "authentication failed" });
      if ((auth & AUTH_OWNER) === 0 && !doc.hasPermission("edit")) {
        throw new EngineError("E_PERMISSION_DENIED", { op: "decrypt", msg: "owner password needed" });
      }
    }
    return { out: save(doc, "garbage=deduplicate,compress,encrypt=none"), pages: doc.countPages() };
  });
  ctx.progress(0.6);

  const checks = withDoc(new mupdf.PDFDocument(out), (d): Check[] => [
    { id: "not-encrypted", label: "Opens without a password", pass: !d.needsPassword() && !isEncrypted(d) },
    pageCountCheck(d, pages),
  ]);
  ctx.progress(1);
  return { outputs: [out], report: { checks, warnings: [], stats: { pages } } };
};
