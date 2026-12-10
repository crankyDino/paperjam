import type { Report } from "../../contracts.ts";

export interface OpContext {
  /** 0..1 */
  progress(p: number): void;
  /** The images each input was loaded from, where it was made from one (SPEC-IMAGES §2). */
  originals?: (Uint8Array | undefined)[];
}

export interface OpOutput {
  outputs: Uint8Array[];
  report: Report;
}

/** An op is a pure function of its input bytes: inputs are never modified. */
export type Op<O> = (inputs: Uint8Array[], options: O, ctx: OpContext) => OpOutput;
