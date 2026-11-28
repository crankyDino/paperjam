import type { Report } from "../../contracts.ts";

export interface OpContext {
  /** 0..1 */
  progress(p: number): void;
}

export interface OpOutput {
  outputs: Uint8Array[];
  report: Report;
}

/** An op is a pure function of its input bytes: inputs are never modified. */
export type Op<O> = (inputs: Uint8Array[], options: O, ctx: OpContext) => OpOutput;

export const emptyReport = (): Report => ({ checks: [], stats: {}, warnings: [] });
