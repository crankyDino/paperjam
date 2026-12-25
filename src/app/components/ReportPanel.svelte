<script lang="ts">
  // Verification results (SPEC §7.1). Status is icon + text, never colour
  // alone. Failed checks block the download until the user confirms.
  import { CATALOGUE } from "../../errors.ts";
  import { download, handleAction } from "../actions.svelte.ts";
  import { job, opLabel } from "../state/pipeline.svelte.ts";

  const r = $derived(job.result);

  function downloadAnyway() {
    if (window.confirm("Some checks failed. The file may still contain what you tried to remove or protect. Download it anyway?")) {
      job.overridden = true;
      void download();
    }
  }
</script>

{#if r}
  <section id="report" aria-labelledby="report-h" class="border-b border-zinc-200 p-5 dark:border-zinc-800">
    <h3 id="report-h" class="mb-2 font-mono text-[11px] font-medium tracking-[0.2em] text-zinc-500 uppercase">Verification</h3>
    <p class={["mb-3 text-sm font-medium", r.ok ? "text-green-700 dark:text-green-400" : "text-red-700 dark:text-red-400"]} data-testid="report-summary">
      <span aria-hidden="true">{r.ok ? "✓" : "✗"}</span>
      {r.ok ? "All checks passed" : "Some checks failed — the file was not downloaded"}
    </p>
    {#each r.reports as step, si (si)}
      <h3 class="mt-2 text-xs font-semibold tracking-wide text-zinc-500 uppercase">{opLabel(step.op)}</h3>
      <ul class="mt-1 flex flex-col gap-1" data-testid="checks">
        {#each step.report.checks as c (c.id)}
          <li class="flex gap-2 text-sm" data-check={c.id} data-pass={c.pass}>
            <span aria-hidden="true" class={c.pass ? "text-green-700 dark:text-green-400" : "text-red-700 dark:text-red-400"}>{c.pass ? "✓" : "✗"}</span>
            <span><span class="sr-only">{c.pass ? "Passed: " : "Failed: "}</span>{c.label}{#if c.detail}<span class="block text-xs text-zinc-500">{c.detail}</span>{/if}</span>
          </li>
        {/each}
        {#each step.report.warnings as w, wi (wi)}
          <li class="text-sm" data-warning={w.code}>
            {#if w.code === "E_REDACT_LEAK"}
              <button
                type="button"
                class="flex w-full items-start gap-2 rounded px-1 py-0.5 text-left hover:bg-amber-50 dark:hover:bg-amber-950/40"
                title="Scroll to the file and highlight where this text still appears"
                onclick={() => handleAction("show-matches")}
              >
                <span aria-hidden="true" class="text-amber-700 dark:text-amber-400">!</span>
                <span><span class="sr-only">Warning: </span>{CATALOGUE[w.code].title}<span class="block text-xs text-zinc-500">{w.detail}</span></span>
              </button>
            {:else}
              <div class="flex items-start gap-2">
                <span aria-hidden="true" class="text-amber-700 dark:text-amber-400">!</span>
                <span><span class="sr-only">Warning: </span>{CATALOGUE[w.code].title}<span class="block text-xs text-zinc-500">{w.detail}</span></span>
              </div>
            {/if}
          </li>
        {/each}
        {#if Object.keys(step.report.stats).length}
          <li class="text-xs text-zinc-500">
            {Object.entries(step.report.stats).map(([k, v]) => `${k.replace(/_/g, " ")}: ${v}`).join(" · ")}
          </li>
        {/if}
      </ul>
    {/each}
    {#if !r.ok}
      <button type="button" class="mt-3 rounded-md border border-red-700 px-3 py-1.5 text-sm text-red-700 hover:bg-red-50 dark:text-red-400" onclick={downloadAnyway}>Download anyway…</button>
    {/if}
    <p class="mt-3 text-xs text-zinc-500">The output is re-opened from scratch and checked, rather than trusting the code that made it. Always look it over before sharing.</p>
  </section>
{/if}
