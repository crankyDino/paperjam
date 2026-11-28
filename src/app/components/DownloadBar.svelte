<script lang="ts">
  import { continueWithOutput, download, output } from "../actions.svelte.ts";
  import { job } from "../state/pipeline.svelte.ts";

  const r = $derived(job.result);
  const canDownload = $derived(!!r && (r.ok || job.overridden));
</script>

{#if r && output.name && canDownload}
  <section aria-labelledby="dl-h" class="border-b border-zinc-200 p-5 dark:border-zinc-800">
    <h3 id="dl-h" class="mb-2 font-mono text-[11px] font-medium tracking-[0.2em] text-zinc-500 uppercase">Download</h3>
    <p class="truncate text-sm" data-testid="output-name">{output.name} <span class="text-zinc-500">· {Math.max(1, Math.round(output.size / 1024))} KB</span></p>
    <p class="mt-1 text-xs break-all text-zinc-500">SHA-256: <span data-testid="output-sha256">{output.sha256}</span></p>
    <div class="mt-2 flex flex-wrap gap-2">
      <button type="button" class="rounded-lg border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 dark:border-zinc-800 dark:hover:bg-zinc-800/60" onclick={download}>Download again</button>
      <button type="button" class="rounded-lg border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 dark:border-zinc-800 dark:hover:bg-zinc-800/60" onclick={continueWithOutput}>Keep working on the output</button>
    </div>
  </section>
{/if}
