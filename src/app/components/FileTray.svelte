<script lang="ts">
  import { openFiles, removeDoc, status } from "../actions.svelte.ts";
  import { docs, files, ui } from "../state/docs.svelte.ts";
  import { label } from "../ui.ts";

  let input: HTMLInputElement;

  function onChange() {
    if (input.files?.length) void openFiles(input.files);
    input.value = "";
  }

  async function reopen(id: string) {
    const f = files.get(id);
    removeDoc(id, false);
    if (f) await openFiles([f]);
  }
</script>

<section aria-labelledby="files-h" class="flex flex-col gap-3 border-b border-zinc-200 p-5 dark:border-zinc-800">
  <h3 id="files-h" class={label}>Files</h3>
  <input id="fileInput" bind:this={input} type="file" accept="application/pdf,.pdf" multiple class="sr-only" onchange={onChange} disabled={status.engine !== "ready"} />
  <label
    for="fileInput"
    class={[
      "flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed border-zinc-300 px-4 py-6 text-center hover:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-950/60 dark:hover:border-zinc-600",
      status.engine !== "ready" && "pointer-events-none opacity-40",
    ]}
  >
    <svg viewBox="0 0 24 24" class="size-6 text-zinc-500" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M5 15v4h14v-4" />
    </svg>
    <span class="text-sm text-zinc-600 dark:text-zinc-400">Drop PDFs or <span class="font-medium text-zinc-900 dark:text-white">click to browse</span></span>
    <span class="text-xs text-zinc-500">Several at once to merge · stays on this device</span>
  </label>

  {#if docs.length}
    <ul class="flex flex-col gap-1" aria-label="Open files">
      {#each docs as d (d.id)}
        <li
          class={[
            "flex items-center gap-2 rounded-lg border px-3 py-2",
            ui.activeId === d.id ? "border-zinc-300 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800/50" : "border-transparent hover:bg-zinc-50 dark:hover:bg-zinc-800/30",
          ]}
        >
          <button type="button" class="min-w-0 flex-1 truncate text-left text-sm" aria-current={ui.activeId === d.id} onclick={() => (ui.activeId = d.id)}>
            {d.name}
            <span class="text-zinc-500">· {d.status === "locked" ? "locked" : `${d.pages} page${d.pages === 1 ? "" : "s"}`}</span>
          </button>
          {#if d.status === "lost"}
            <button type="button" class="rounded-md bg-amber-100 px-2 py-0.5 text-xs text-amber-900" onclick={() => reopen(d.id)}>Re-open</button>
          {/if}
          {#if d.hasLayers}
            <span class="rounded-md bg-amber-100 px-1.5 text-xs text-amber-900" title="Has layers: hidden content possible">⚠ layers</span>
          {/if}
          <button type="button" class="rounded-md px-1.5 text-zinc-500 hover:bg-zinc-200 hover:text-zinc-900 dark:hover:bg-zinc-700 dark:hover:text-white" aria-label={`Close ${d.name}`} onclick={() => removeDoc(d.id)}>✕</button>
        </li>
      {/each}
    </ul>
  {/if}
</section>
