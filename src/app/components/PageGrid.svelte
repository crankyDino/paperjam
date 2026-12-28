<script lang="ts">
  // The pages sidebar: thumbnails of every open file's pages, in merge order.
  // Click to jump to a page; reorder by drag or keyboard (Alt + arrow keys),
  // rotate (R), delete (Delete). Thumbnails render lazily as they scroll in.
  import { renderPage } from "../actions.svelte.ts";
  import { docs, grid, includeInDownload, modeDocs, setIncludeInDownload, ui, type GridPage } from "../state/docs.svelte.ts";
  import { app } from "../state/mode.svelte.ts";
  import { label as sectionLabel, panelHeader, pickAllBtn } from "../ui.ts";

  let announce = $state("");
  let dragFrom: number | null = null;

  // The grid holds every open file's pages; each mode shows and reorders only its own.
  const shown = $derived(grid.filter((g) => docs.find((d) => d.id === g.docId)?.mode === app.mode));

  const nameOf = (id: string) => docs.find((d) => d.id === id)?.name ?? "";
  const label = (g: GridPage, i: number) => `${nameOf(g.docId)} page ${g.page + 1}, position ${i + 1} of ${shown.length}${g.rotate ? `, rotated ${g.rotate}°` : ""}`;

  /** Positions in `shown` are mapped onto the full grid by key. */
  const at = (i: number) => grid.findIndex((g) => g.key === shown[i]?.key);

  function move(from: number, to: number) {
    if (to < 0 || to >= shown.length || from === to) return;
    const key = shown[from]!.key;
    // `shown` shrinks as soon as the page leaves the grid, so find the target first.
    const targetKey = shown[to]!.key;
    const [item] = grid.splice(at(from), 1);
    const target = grid.findIndex((g) => g.key === targetKey);
    grid.splice(to > from ? target + 1 : target, 0, item!);
    announce = `Moved to position ${to + 1} of ${shown.length}`;
    queueMicrotask(() => document.querySelector<HTMLElement>(`[data-tile="${key}"]`)?.focus());
  }

  function rotate(i: number) {
    const g = shown[i]!;
    g.rotate = ((g.rotate + 90) % 360) as GridPage["rotate"];
    announce = `Rotated to ${g.rotate}°`;
  }

  function remove(i: number) {
    grid.splice(at(i), 1);
    announce = `Page removed. ${shown.length} left.`;
    queueMicrotask(() => document.querySelectorAll<HTMLElement>("[data-tile]")[Math.min(i, shown.length - 1)]?.focus());
  }

  /** Show this page in the document view (switching file if needed). */
  function jumpTo(g: GridPage) {
    const switching = ui.activeId !== g.docId;
    ui.activeId = g.docId;
    const go = () => document.querySelector(`[data-page-num="${g.page + 1}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    if (switching) setTimeout(go, 50);
    else go();
  }

  function onKey(e: KeyboardEvent, i: number) {
    if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowUp")) move(i, i - 1);
    else if (e.altKey && (e.key === "ArrowRight" || e.key === "ArrowDown")) move(i, i + 1);
    else if (e.key === "r" || e.key === "R") rotate(i);
    else if (e.key === "Delete" || e.key === "Backspace") remove(i);
    else if (e.key === "Enter" || e.key === " ") jumpTo(shown[i]!);
    else return;
    e.preventDefault();
  }

  function thumb(canvas: HTMLCanvasElement, g: { docId: string; page: number }) {
    let done = false;
    const io = new IntersectionObserver(async (entries) => {
      if (done || !entries.some((e) => e.isIntersecting)) return;
      done = true;
      const r = await renderPage(g.docId, g.page, 0.25);
      if (!r) return; // reported by renderPage
      canvas.width = r.width;
      canvas.height = r.height;
      canvas.getContext("2d")!.putImageData(new ImageData(r.rgba as Uint8ClampedArray<ArrayBuffer>, r.width, r.height), 0, 0);
    }, { rootMargin: "400px" });
    io.observe(canvas);
    return { destroy: () => io.disconnect() };
  }
</script>

<div class={panelHeader}>
  <h2 class={sectionLabel}>Pages</h2>
  {#if app.mode === "image" && shown.length}
    <!-- Same ticks as the Files list: one shared includeInDownload map. -->
    <span class="-mx-1 flex">
      <button type="button" class={pickAllBtn} title="Include every open image in the download" onclick={() => setIncludeInDownload(true)}>Select all</button>
      <button type="button" class={pickAllBtn} title="Leave every image out of the download (they are still processed)" onclick={() => setIncludeInDownload(false)}>Deselect all</button>
    </span>
  {/if}
  <span class="ml-auto font-mono text-xs text-zinc-500">{shown.length}</span>
</div>
<p class="sr-only" aria-live="polite">{announce}</p>

<div class="min-h-0 flex-1 overflow-y-auto p-3">
  <ol class="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-3 md:grid-cols-1" aria-label="Pages in merge order">
    {#each shown as g, i (g.key)}
      <li
        class={[
          "group relative flex flex-col gap-1.5 rounded-lg border p-2 focus-within:border-accent-500",
          g.docId === ui.activeId ? "border-zinc-300 dark:border-zinc-700" : "border-transparent hover:border-zinc-200 dark:hover:border-zinc-800",
        ]}
        draggable="true"
        ondragstart={() => (dragFrom = i)}
        ondragover={(e) => e.preventDefault()}
        ondrop={(e) => {
          e.preventDefault();
          if (dragFrom !== null) move(dragFrom, i);
          dragFrom = null;
        }}
      >
        {#if app.mode === "image"}
          <!-- An image is one page of one file, so this tick is the file's. -->
          <input
            type="checkbox"
            class="absolute top-3 left-3 z-10 size-4 accent-zinc-900 dark:accent-white"
            bind:checked={includeInDownload[g.docId]}
            title="Include in the download. Unticked images are still processed, just not saved."
            aria-label={`Include ${nameOf(g.docId)} in download`}
          />
        {/if}
        <div
          data-tile={g.key}
          tabindex="0"
          role="button"
          aria-label={label(g, i)}
          aria-roledescription="sortable page"
          class="flex aspect-[3/4] cursor-pointer items-center justify-center overflow-hidden rounded-md bg-zinc-100 outline-none dark:bg-zinc-950"
          onclick={() => jumpTo(g)}
          onkeydown={(e) => onKey(e, i)}
        >
          <canvas use:thumb={{ docId: g.docId, page: g.page }} class="max-h-full max-w-full shadow ring-1 ring-black/5 transition-transform" style:transform={`rotate(${g.rotate}deg)`}></canvas>
        </div>
        <div class="flex items-center gap-1 text-xs text-zinc-500">
          <span class="min-w-0 flex-1 truncate font-mono" title={nameOf(g.docId)}>{i + 1}{modeDocs().length > 1 ? ` · ${nameOf(g.docId)}` : ""} · p{g.page + 1}</span>
          <button type="button" class="rounded px-1 opacity-60 group-hover:opacity-100 hover:bg-zinc-200 dark:hover:bg-zinc-800" aria-label={`Rotate ${label(g, i)}`} onclick={() => rotate(i)}>⟳</button>
          <button type="button" class="rounded px-1 opacity-60 group-hover:opacity-100 hover:bg-zinc-200 dark:hover:bg-zinc-800" aria-label={`Remove ${label(g, i)}`} onclick={() => remove(i)}>✕</button>
        </div>
      </li>
    {/each}
  </ol>
  <p class="mt-3 text-[11px] leading-relaxed text-zinc-500">Drag, or focus and press <kbd>Alt</kbd>+arrows to reorder. <kbd>R</kbd> rotates, <kbd>Delete</kbd> removes. Used by Merge.</p>
</div>
