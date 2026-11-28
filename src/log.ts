// Structured, privacy-safe logging (SPEC §8.4): one logfmt line per entry,
// in an in-memory ring buffer. Only allowlisted keys are written, so file
// names, text, passwords and coordinates can't end up in a log.

export type Level = "event" | "warn" | "error" | "debug";

export interface LogFields {
  code?: string;
  evt?: string;
  op?: string;
  /** Random document ID, never a name. */
  doc?: string;
  pages?: number;
  size_kb?: number;
  in_kb?: number;
  out_kb?: number;
  ms?: number;
  dpi?: number;
  preset?: string;
  /** Count only. */
  boxes?: number;
  check?: string;
  pass?: boolean;
  browser?: string;
  app_version?: string;
  engine_version?: string;
  /** From a fixed template. Scrubbed of paths and file names anyway. */
  msg?: string;
  /** Verbose mode only. Scrubbed. */
  stack?: string;
}

const ALLOWED: ReadonlySet<string> = new Set<keyof LogFields>([
  "code", "evt", "op", "doc", "pages", "size_kb", "in_kb", "out_kb", "ms", "dpi", "preset", "boxes",
  "check", "pass", "browser", "app_version", "engine_version", "msg", "stack",
]);

export interface LogSettings {
  enabled: boolean;
  verbose: boolean;
  maxEntries: number;
}

export const DEFAULT_SETTINGS: LogSettings = { enabled: true, verbose: false, maxEntries: 2000 };

export interface Logger {
  event(f: LogFields): void;
  warn(f: LogFields): void;
  error(f: LogFields): void;
  debug(f: LogFields): void;
  entries(): string[];
  /** The `.log` file contents. */
  export(): string;
  clear(): void;
}

/** Mask anything that looks like a path, URL to a local file, or file name. */
export function scrub(s: string): string {
  return s
    .replace(/\b(?:file|blob):\/\/\/?[^\s"'()]*/g, "<path>")
    .replace(/\b[A-Za-z]:\\[^\s"'()]*/g, "<path>")
    .replace(/(?:~|\.{1,2})?(?:\/[^\s/"'():]+)+\/?(?:[^\s"'():]*(?:\s[^\s/"'():]+)*\.[A-Za-z0-9]{1,5})?/g, "<path>")
    .replace(/\b[\w.-]+\.(?:pdf|PDF|docx?|xlsx?|png|jpe?g|txt|zip)\b/g, "<file>");
}

function formatValue(v: string | number | boolean): string {
  if (typeof v !== "string") return String(v);
  if (/^[^\s"=\\]+$/.test(v)) return v;
  return '"' + v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t") + '"';
}

export function createLogger(opts: { settings: () => LogSettings; now?: () => Date }): Logger {
  const now = opts.now ?? (() => new Date());
  let lines: string[] = [];

  function write(level: Level, fields: LogFields) {
    const s = opts.settings();
    if (!s.enabled) return;
    if (level === "debug" && !s.verbose) return;
    const parts = [now().toISOString(), `level=${level}`];
    for (const [k, raw] of Object.entries(fields)) {
      if (!ALLOWED.has(k) || raw === undefined || raw === null) continue;
      if (k === "stack" && !s.verbose) continue;
      let v = raw as string | number | boolean;
      if (typeof v === "string" && (k === "msg" || k === "stack")) v = scrub(v);
      parts.push(`${k}=${formatValue(v)}`);
    }
    lines.push(parts.join(" "));
    if (lines.length > s.maxEntries) lines = lines.slice(lines.length - s.maxEntries);
  }

  return {
    event: (f) => write("event", f),
    warn: (f) => write("warn", f),
    error: (f) => write("error", f),
    debug: (f) => write("debug", f),
    entries: () => [...lines],
    export: () => (lines.length ? lines.join("\n") + "\n" : ""),
    clear: () => {
      lines = [];
    },
  };
}

// ---------------------------------------------------------------------------
// Settings persistence (settings only, never logs)
// ---------------------------------------------------------------------------

export interface SettingsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const KEY = "paperjam.settings";

export function loadSettings(storage: SettingsStorage): LogSettings {
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const p = JSON.parse(raw) as Partial<LogSettings>;
    return {
      enabled: typeof p.enabled === "boolean" ? p.enabled : DEFAULT_SETTINGS.enabled,
      verbose: typeof p.verbose === "boolean" ? p.verbose : DEFAULT_SETTINGS.verbose,
      maxEntries: Number.isInteger(p.maxEntries) && p.maxEntries! > 0 ? p.maxEntries! : DEFAULT_SETTINGS.maxEntries,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(storage: SettingsStorage, s: LogSettings): void {
  storage.setItem(KEY, JSON.stringify(s));
}
