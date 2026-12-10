// Which toolkit is showing (SPEC-IMAGES §6): PDF mode or Image mode. Held for
// the session only, never stored, so nothing is left behind on shared machines.

export type Mode = "pdf" | "image";

export const app = $state({ mode: "pdf" as Mode });
