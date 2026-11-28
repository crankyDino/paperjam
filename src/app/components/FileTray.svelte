<script lang="ts">
  import { openFiles, removeDoc, status } from "../actions.svelte.ts";
  import { docs, files, ui } from "../state/docs.svelte.ts";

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

<section aria-labelledby="files-h" class="rounded-card bg-white p-4 shadow-sm dark:bg-zinc-900">
  <div class="mb-2 flex items-center justify-between">
    <h2 id="files-h" class="font-semibold">Files</h2>
    <label
      for="fileInput"
      class={[
        "cursor-pointer rounded-md bg-accent-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-700",
        status.engine !== "ready" && "pointer-events-none opacity-50",
      ]}>Open PDF…</label
    >
    <input id="fileInput" bind:this={input} type="file" accept="application/pdf,.pdf" multiple class="sr-only" onchange={onChange} disabled={status.engine !== "ready"} />
  </div>

  {#if docs.length === 0}
    <p class="text-sm text-zinc-600 dark:text-zinc-400">No files open.</p>
  {:else}
    <ul class="flex flex-col gap-1" aria-label="Open files">
      {#each docs as d (d.id)}
        <li class={["flex items-center gap-2 rounded-md px-2 py-1.5", ui.activeId === d.id && "bg-zinc-100 dark:bg-zinc-800"]}>
          <button type="button" class="min-w-0 flex-1 truncate text-left text-sm" aria-current={ui.activeId === d.id} onclick={() => (ui.activeId = d.id)}>
            {d.name}
            <span class="text-zinc-500">· {d.status === "locked" ? "locked" : `${d.pages} page${d.pages === 1 ? "" : "s"}`}</span>
          </button>
          {#if d.status === "lost"}
            <button type="button" class="rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-900" onclick={() => reopen(d.id)}>Re-open</button>
          {/if}
          {#if d.hasLayers}
            <span class="rounded bg-amber-100 px-1.5 text-xs text-amber-900" title="Has layers: hidden content possible">⚠ layers</span>
          {/if}
          <button type="button" class="rounded px-1.5 text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-700" aria-label={`Close ${d.name}`} onclick={() => removeDoc(d.id)}>✕</button>
        </li>
      {/each}
    </ul>
  {/if}
</section>
