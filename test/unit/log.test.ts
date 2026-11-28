import { describe, expect, test } from "vitest";
import { DEFAULT_SETTINGS, createLogger, loadSettings, saveSettings, scrub, type LogSettings } from "../../src/log.ts";

const T = new Date("2026-11-28T10:15:05.410Z");
const logger = (s: Partial<LogSettings> = {}) => {
  const settings = { ...DEFAULT_SETTINGS, ...s };
  return createLogger({ settings: () => settings, now: () => T });
};

describe("logfmt lines", () => {
  test("an event is one timestamped logfmt line", () => {
    const l = logger();
    l.event({ evt: "op.done", op: "compress", doc: "d3", in_kb: 840, out_kb: 512, ms: 1204 });
    expect(l.entries()).toEqual(["2026-11-28T10:15:05.410Z level=event evt=op.done op=compress doc=d3 in_kb=840 out_kb=512 ms=1204"]);
  });

  test("values with spaces, quotes or newlines are quoted and escaped onto one line", () => {
    const l = logger();
    l.warn({ code: "E_DOWNSAMPLE_UNSUPPORTED", msg: 'fell back "lossless"\nnext' });
    expect(l.entries()).toEqual([
      '2026-11-28T10:15:05.410Z level=warn code=E_DOWNSAMPLE_UNSUPPORTED msg="fell back \\"lossless\\"\\nnext"',
    ]);
  });

  test("booleans and numbers are written bare", () => {
    const l = logger();
    l.event({ evt: "check", check: "page-count", pass: false, pages: 3 });
    expect(l.entries()[0]).toBe("2026-11-28T10:15:05.410Z level=event evt=check check=page-count pass=false pages=3");
  });
});

describe("privacy", () => {
  test("keys outside the allowlist are never written", () => {
    const l = logger({ verbose: true });
    l.event({ evt: "file.loaded", name: "Payslip.pdf", password: "hunter2", text: "secret" } as never);
    expect(l.export()).not.toMatch(/Payslip|hunter2|secret|name=|password=|text=/);
    expect(l.entries()).toHaveLength(1);
  });

  test("the scrubber masks paths and file names", () => {
    expect(scrub("at /home/u/Secret Docs/x.js:1 in /home/u/Secret.pdf")).not.toMatch(/home|Secret/);
    expect(scrub("open C:\\Users\\bob\\y.pdf failed")).not.toMatch(/bob|y\.pdf/);
    expect(scrub("at file:///home/u/paperjam/dist/index.html:1:2")).not.toContain("/home/u");
    expect(scrub("report-Q3.PDF")).not.toContain("report-Q3");
    expect(scrub("authentication failed")).toBe("authentication failed");
  });

  test("msg is scrubbed in every mode", () => {
    const l = logger();
    l.error({ code: "E_UNEXPECTED", msg: "cannot open /home/u/Secret.pdf" });
    expect(l.export()).not.toContain("Secret");
  });
});

describe("modes", () => {
  test("debug entries and stack traces only in verbose mode", () => {
    const quiet = logger();
    quiet.debug({ msg: "detail" });
    quiet.error({ code: "E_UNEXPECTED", stack: "Error: x\n    at f (/home/u/a.js:1:2)" });
    expect(quiet.entries()).toEqual(["2026-11-28T10:15:05.410Z level=error code=E_UNEXPECTED"]);

    const loud = logger({ verbose: true });
    loud.debug({ msg: "detail" });
    loud.error({ code: "E_UNEXPECTED", stack: "Error: x\n    at f (/home/u/a.js:1:2)" });
    expect(loud.entries()[0]).toBe("2026-11-28T10:15:05.410Z level=debug msg=detail");
    expect(loud.entries()[1]).toMatch(/^2026-11-28T10:15:05.410Z level=error code=E_UNEXPECTED stack="Error: x\\n {4}at f \(<path>:1:2\)"$/);
  });

  test("logging off records nothing", () => {
    const l = logger({ enabled: false });
    l.event({ evt: "app.start" });
    l.error({ code: "E_UNEXPECTED" });
    expect(l.entries()).toEqual([]);
  });

  test("the ring buffer keeps the newest maxEntries", () => {
    const l = logger({ maxEntries: 2 });
    l.event({ evt: "a" });
    l.event({ evt: "b" });
    l.event({ evt: "c" });
    expect(l.entries().map((e) => e.split(" ")[2])).toEqual(["evt=b", "evt=c"]);
  });

  test("export is the .log file text; clear empties it", () => {
    const l = logger();
    l.event({ evt: "a" });
    l.event({ evt: "b" });
    expect(l.export()).toBe(l.entries().join("\n") + "\n");
    l.clear();
    expect(l.entries()).toEqual([]);
  });
});

describe("settings", () => {
  const memoryStorage = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), keys: () => [...m.keys()] };
  };

  test("defaults: on, not verbose, 2000 entries", () => {
    expect(DEFAULT_SETTINGS).toEqual({ enabled: true, verbose: false, maxEntries: 2000 });
    expect(loadSettings(memoryStorage())).toEqual(DEFAULT_SETTINGS);
  });

  test("round-trip through storage; logs are never written to it", () => {
    const s = memoryStorage();
    saveSettings(s, { enabled: false, verbose: true, maxEntries: 50 });
    expect(loadSettings(s)).toEqual({ enabled: false, verbose: true, maxEntries: 50 });
    const l = createLogger({ settings: () => loadSettings(s) });
    l.event({ evt: "a" });
    expect(s.keys()).toEqual(["paperjam.settings"]);
  });

  test("corrupt stored settings fall back to defaults", () => {
    const s = memoryStorage();
    s.setItem("paperjam.settings", "{not json");
    expect(loadSettings(s)).toEqual(DEFAULT_SETTINGS);
  });
});
