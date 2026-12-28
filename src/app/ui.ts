// Shared class strings for the panel look. Tailwind needs every class
// written out in full somewhere in the source, which these are.

/** Small monospace section label: "CONTROLS", "OUTPUT", "FILES". */
export const label = "font-mono text-[11px] font-medium tracking-[0.2em] uppercase text-zinc-500";

/** A bordered panel. */
export const panel = "rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900/40";

/** Header strip at the top of a panel. */
export const panelHeader = "flex h-12 shrink-0 items-center gap-3 border-b border-zinc-200 px-5 dark:border-zinc-800";

export const input =
  "w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm outline-none placeholder:text-zinc-400 focus:border-zinc-500 dark:border-zinc-800 dark:bg-zinc-950 dark:placeholder:text-zinc-600 dark:focus:border-zinc-600";

/** Outline button. */
export const button =
  "rounded-lg border border-zinc-300 px-3 py-1.5 text-sm font-medium hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-800 dark:hover:bg-zinc-800/60";

/** Solid, high-contrast primary button. */
export const primary =
  "rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-40 dark:bg-white dark:text-zinc-900 dark:hover:bg-zinc-200";

/** Small text button in a section header: "Select all" / "Deselect all". */
export const pickAllBtn = "rounded px-1 py-0.5 text-xs whitespace-nowrap text-zinc-500 hover:bg-zinc-200 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-white";

/** Value badge next to a label, e.g. "150 dpi". */
export const badge = "rounded-md border border-zinc-200 px-2 py-0.5 font-mono text-xs text-zinc-700 dark:border-zinc-800 dark:text-zinc-300";
