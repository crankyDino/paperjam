// Logger + logging settings (SPEC §8.4). Settings persist in localStorage;
// logs live only in memory and vanish with the tab.

import { createLogger, loadSettings, saveSettings, type LogFields, type Logger, type LogSettings } from "../../log.ts";

const storage: Pick<Storage, "getItem" | "setItem"> = (() => {
  try {
    localStorage.getItem("probe");
    return localStorage;
  } catch {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  }
})();

export const logSettings: LogSettings = $state(loadSettings(storage));

export function updateLogSettings(next: Partial<LogSettings>): void {
  Object.assign(logSettings, next);
  saveSettings(storage, { ...logSettings });
}

/** Bumped on every write so views of the log re-read it. */
export const logRevision = $state({ n: 0 });

const base = createLogger({ settings: () => logSettings });
const bump =
  (fn: (f: LogFields) => void) =>
  (f: LogFields): void => {
    fn(f);
    logRevision.n++;
  };

export const logger: Logger = {
  event: bump(base.event),
  warn: bump(base.warn),
  error: bump(base.error),
  debug: bump(base.debug),
  entries: base.entries,
  export: base.export,
  clear: () => {
    base.clear();
    logRevision.n++;
  },
};
