<script lang="ts">
  import { openFiles, removeDoc, status } from "../actions.svelte.ts";
  import { files, includeInDownload, modeDocs, setIncludeInDownload, ui } from "../state/docs.svelte.ts";
  import { app } from "../state/mode.svelte.ts";
  import { settings } from "../state/pipeline.svelte.ts";
  import { label, pickAllBtn } from "../ui.ts";

  const isImage = $derived(app.mode === "image");
  const shown = $derived(modeDocs());
  const ACCEPT = {
    pdf: "application/pdf,.pdf",
    image: "image/jpeg,image/png,image/webp,image/gif,image/bmp,image/avif,.jpg,.jpeg,.png,.webp,.gif,.bmp,.avif",
  } as const;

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

  // Renaming a file: the new name is used for anything saved from it (SPEC §7.1).
  let editingId = $state<string | null>(null);
  let draft = $state("");

  function startRename(id: string, current: string) {
    editingId = id;
    draft = current;
    queueMicrotask(() => document.getElementById(`rename-${id}`)?.focus());
  }

  function commitRename(d: { id: string; name: string }) {
    if (editingId !== d.id) return;
    editingId = null;
    const name = draft.trim().replace(/[/\\]/g, "-");
    if (name && name !== d.name) d.name = name;
  }

  function cancelRename() {
    editingId = null;
  }
</script>

<section aria-labelledby="files-h" class="flex flex-col gap-3 border-b border-zinc-200 p-5 dark:border-zinc-800">
  <div class="flex items-center gap-2">
    <h3 id="files-h" class={label}>Files</h3>
    {#if isImage && shown.length}
      <!-- Ticks choose which images go into the download; every image is still processed. -->
      <span class="ml-auto flex gap-1">
        <button type="button" class={pickAllBtn} title="Include every open image in the download" onclick={() => setIncludeInDownload(true)}>Select all</button>
        <button type="button" class={pickAllBtn} title="Leave every image out of the download (they are still processed)" onclick={() => setIncludeInDownload(false)}>Deselect all</button>
      </span>
    {/if}
  </div>
  <input id="fileInput" bind:this={input} type="file" accept={ACCEPT[app.mode]} multiple class="sr-only" onchange={onChange} disabled={status.engine !== "ready"} />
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
    <span class="text-sm text-zinc-600 dark:text-zinc-400">Drop {isImage ? "images" : "PDFs"} or <span class="font-medium text-zinc-900 dark:text-white">click to browse</span></span>
    <span class="text-xs text-zinc-500">{isImage ? "JPEG, PNG, WebP, GIF, BMP · several at once to merge" : "Several at once to merge"} · stays on this device</span>
  </label>

  {#if isImage}
    <label class="flex items-start gap-2 text-xs text-zinc-500">
      <input type="checkbox" class="mt-0.5 accent-zinc-900 dark:accent-white" bind:checked={settings.imageOpen.keepMetadata} />
      <span>Keep EXIF and other metadata when opening. Images are cleaned by default; the <strong>Scrub metadata</strong> step removes it later.</span>
    </label>
  {/if}

  {#if shown.length}
    <ul class="flex flex-col gap-1" aria-label="Open files">
      {#each shown as d (d.id)}
        <li
          class={[
            "flex items-center gap-2 rounded-lg border px-3 py-2",
            ui.activeId === d.id ? "border-zinc-300 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800/50" : "border-transparent hover:bg-zinc-50 dark:hover:bg-zinc-800/30",
          ]}
        >
          {#if isImage}
            <input
              type="checkbox"
              class="shrink-0 accent-zinc-900 dark:accent-white"
              bind:checked={includeInDownload[d.id]}
              title="Include in the download. Unticked images are still processed, just not saved."
              aria-label={`Include ${d.name} in download`}
            />
          {/if}
          {#if editingId === d.id}
            <input
              id={`rename-${d.id}`}
              type="text"
              class="min-w-0 flex-1 rounded border border-zinc-300 bg-white px-1.5 py-0.5 text-sm dark:border-zinc-600 dark:bg-zinc-900"
              bind:value={draft}
              title="Rename this file. Press Enter to save, Escape to cancel."
              aria-label={`New name for ${d.name}`}
              onblur={() => commitRename(d)}
              onkeydown={(e) => {
                if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
                else if (e.key === "Escape") cancelRename();
              }}
            />
          {:else}
            <button
              type="button"
              class="min-w-0 flex-1 truncate text-left text-sm"
              aria-current={ui.activeId === d.id}
              title={`Switch to ${d.name}`}
              onclick={() => (ui.activeId = d.id)}
            >
              {d.name}
              <span class="text-zinc-500">· {d.status === "locked" ? "locked" : `${d.pages} page${d.pages === 1 ? "" : "s"}`}</span>
            </button>
          {/if}
          {#if d.status === "lost"}
            <button type="button" class="rounded-md bg-amber-100 px-2 py-0.5 text-xs text-amber-900" title="The file's bytes were released from memory. Re-open it from disk to use it again." onclick={() => reopen(d.id)}>Re-open</button>
          {/if}
          {#if d.hasLayers}
            <span class="rounded-md bg-amber-100 px-1.5 text-xs text-amber-900" title="Has layers: hidden content possible">⚠ layers</span>
          {/if}
          {#if editingId !== d.id}
            <button
              type="button"
              class="rounded-md px-1.5 text-zinc-500 hover:bg-zinc-200 hover:text-zinc-900 dark:hover:bg-zinc-700 dark:hover:text-white"
              title={`Rename ${d.name}. The new name is used when you save.`}
              aria-label={`Rename ${d.name}`}
              onclick={() => startRename(d.id, d.name)}
            >✎</button>
          {/if}
          <button
            type="button"
            class="rounded-md px-1.5 text-zinc-500 hover:bg-zinc-200 hover:text-zinc-900 dark:hover:bg-zinc-700 dark:hover:text-white"
            title={`Close ${d.name}. This only removes it from the app; nothing is deleted from your device.`}
            aria-label={`Close ${d.name}`}
            onclick={() => removeDoc(d.id)}
          >✕</button>
        </li>
      {/each}
    </ul>
  {/if}
</section>
