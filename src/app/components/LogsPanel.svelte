<script lang="ts">
  // View, filter, copy, download and clear the in-memory log (SPEC §8.4).
  import type { Level } from "../../log.ts";
  import { panels } from "../actions.svelte.ts";
  import { logger, logRevision } from "../state/logs.svelte.ts";
  import Modal from "./Modal.svelte";

  let level = $state<"all" | Level>("all");
  const lines = $derived.by(() => {
    void logRevision.n;
    const all = logger.entries();
    return level === "all" ? all : all.filter((l) => l.includes(` level=${level}`));
  });

  function downloadLog() {
    const url = URL.createObjectURL(new Blob([logger.export()], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `paperjam-${new Date().toISOString().replace(/[:.]/g, "-")}.log`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  const btn = "rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800";
</script>

<Modal open={panels.logs} title="Logs" onclose={() => (panels.logs = false)}>
  <p class="text-sm text-zinc-600 dark:text-zinc-400">Logs stay in this tab and never include file names, text, passwords or box positions.</p>
  <div class="flex flex-wrap items-center gap-2">
    <label class="text-sm"
      >Show
      <select class="ml-1 rounded-md border border-zinc-300 bg-white px-2 py-1 dark:border-zinc-700 dark:bg-zinc-950" bind:value={level}>
        <option value="all">All</option>
        <option value="event">Events</option>
        <option value="warn">Warnings</option>
        <option value="error">Errors</option>
        <option value="debug">Debug</option>
      </select>
    </label>
    <button type="button" class={btn} onclick={() => navigator.clipboard?.writeText(lines.join("\n")).catch(() => {})}>Copy</button>
    <button type="button" class={btn} onclick={downloadLog}>Download .log</button>
    <button type="button" class={btn} onclick={() => logger.clear()}>Clear</button>
    <button type="button" class={[btn, "ml-auto"]} onclick={() => (panels.logs = false)}>Close</button>
  </div>
  <pre class="max-h-96 overflow-auto rounded-md bg-zinc-100 p-3 text-xs dark:bg-zinc-950" data-testid="log-lines">{lines.join("\n") || "No entries."}</pre>
</Modal>
