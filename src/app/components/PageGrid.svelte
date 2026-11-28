<script lang="ts">
  // Thumbnails of every open file's pages, in merge order. Reorder by drag or
  // keyboard (Alt + arrow keys), rotate (R), delete (Delete). Thumbnails render
  // lazily as they scroll into view.
  import { engine } from "../engine.ts";
  import { docs, grid, type GridPage } from "../state/docs.svelte.ts";

  let announce = $state("");
  let dragFrom: number | null = null;

  const nameOf = (id: string) => docs.find((d) => d.id === id)?.name ?? "";
  const label = (g: GridPage, i: number) => `${nameOf(g.docId)} page ${g.page + 1}, position ${i + 1} of ${grid.length}${g.rotate ? `, rotated ${g.rotate}°` : ""}`;

  function move(from: number, to: number) {
    if (to < 0 || to >= grid.length || from === to) return;
    const [item] = grid.splice(from, 1);
    grid.splice(to, 0, item!);
    announce = `Moved to position ${to + 1} of ${grid.length}`;
    queueMicrotask(() => document.querySelector<HTMLElement>(`[data-tile="${item!.key}"]`)?.focus());
  }

  function rotate(i: number) {
    const g = grid[i]!;
    g.rotate = ((g.rotate + 90) % 360) as GridPage["rotate"];
    announce = `Rotated to ${g.rotate}°`;
  }

  function remove(i: number) {
    grid.splice(i, 1);
    announce = `Page removed. ${grid.length} left.`;
    queueMicrotask(() => document.querySelectorAll<HTMLElement>("[data-tile]")[Math.min(i, grid.length - 1)]?.focus());
  }

  function onKey(e: KeyboardEvent, i: number) {
    if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowUp")) move(i, i - 1);
    else if (e.altKey && (e.key === "ArrowRight" || e.key === "ArrowDown")) move(i, i + 1);
    else if (e.key === "r" || e.key === "R") rotate(i);
    else if (e.key === "Delete" || e.key === "Backspace") remove(i);
    else return;
    e.preventDefault();
  }

  function thumb(canvas: HTMLCanvasElement, g: { docId: string; page: number }) {
    let done = false;
    const io = new IntersectionObserver(async (entries) => {
      if (done || !entries.some((e) => e.isIntersecting)) return;
      done = true;
      try {
        const r = await engine.render(g.docId, g.page, 0.25);
        canvas.width = r.width;
        canvas.height = r.height;
        canvas.getContext("2d")!.putImageData(new ImageData(r.rgba as Uint8ClampedArray<ArrayBuffer>, r.width, r.height), 0, 0);
      } catch {
        done = false;
      }
    }, { rootMargin: "400px" });
    io.observe(canvas);
    return { destroy: () => io.disconnect() };
  }
</script>

<p class="mb-3 text-sm text-zinc-600 dark:text-zinc-400">
  Drag to reorder, or focus a page and use <kbd>Alt</kbd>+arrows. <kbd>R</kbd> rotates, <kbd>Delete</kbd> removes. Used by <strong>Merge</strong>.
</p>
<p class="sr-only" aria-live="polite">{announce}</p>

<ol class="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-3" aria-label="Pages in merge order">
  {#each grid as g, i (g.key)}
    <li
      class="group flex flex-col gap-1 rounded-card bg-white p-2 shadow-sm focus-within:ring-2 focus-within:ring-accent-500 dark:bg-zinc-900"
      draggable="true"
      ondragstart={() => (dragFrom = i)}
      ondragover={(e) => e.preventDefault()}
      ondrop={(e) => {
        e.preventDefault();
        if (dragFrom !== null) move(dragFrom, i);
        dragFrom = null;
      }}
    >
      <div
        data-tile={g.key}
        tabindex="0"
        role="button"
        aria-label={label(g, i)}
        aria-roledescription="sortable page"
        class="flex aspect-[3/4] items-center justify-center overflow-hidden rounded bg-zinc-50 outline-none dark:bg-zinc-800"
        onkeydown={(e) => onKey(e, i)}
      >
        <canvas use:thumb={{ docId: g.docId, page: g.page }} class="max-h-full max-w-full shadow transition-transform" style:transform={`rotate(${g.rotate}deg)`}></canvas>
      </div>
      <div class="flex items-center gap-1 text-xs">
        <span class="min-w-0 flex-1 truncate" title={nameOf(g.docId)}>{i + 1}. {nameOf(g.docId)} · p{g.page + 1}</span>
        <button type="button" class="rounded px-1 hover:bg-zinc-200 dark:hover:bg-zinc-700" aria-label={`Rotate ${label(g, i)}`} onclick={() => rotate(i)}>⟳</button>
        <button type="button" class="rounded px-1 hover:bg-zinc-200 dark:hover:bg-zinc-700" aria-label={`Remove ${label(g, i)}`} onclick={() => remove(i)}>✕</button>
      </div>
    </li>
  {/each}
</ol>
