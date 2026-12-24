<script lang="ts">
  // Box drawing on full-size pages (ported from the original UI). Shows the
  // redacted preview once boxes have been applied; applied boxes are black
  // in the render and can't be removed.
  import type { Rect, RenderedPage } from "../../contracts.ts";
  import { applyRedactions, renderPage } from "../actions.svelte.ts";
  import { activeDoc, boxCount, boxes, cropCount, crops, matchHighlights, previews } from "../state/docs.svelte.ts";
  import { app } from "../state/mode.svelte.ts";
  import { job, pipeline } from "../state/pipeline.svelte.ts";
  import { input, label, panelHeader } from "../ui.ts";

  let { touchDraw }: { touchDraw: boolean } = $props();

  const SCREEN_SCALE = 1.5 * Math.min(window.devicePixelRatio || 1, 2);
  const doc = $derived(activeDoc());
  const shownId = $derived(doc ? (previews[doc.id]?.id ?? doc.id) : null);
  /** Boxes already burned into the preview, per page (the first N on each page). */
  const burned = $derived(doc ? (previews[doc.id]?.burned ?? {}) : {});
  const pending = $derived(doc ? boxCount(doc.id) - (previews[doc.id]?.applied ?? 0) : 0);

  /** In Image mode, with Crop selected, drag draws the one crop box of a page. */
  type Tool = "redact" | "crop";
  const tool = $derived<Tool>(app.mode === "image" && pipeline.ops.includes("crop") ? "crop" : "redact");
  const cropped = $derived(doc ? cropCount(doc.id) : 0);

  function clearCrops() {
    if (doc) delete crops[doc.id];
  }

  let jump = $state("");
  let container = $state<HTMLDivElement>();

  function goTo() {
    const n = parseInt(jump, 10);
    container?.querySelector(`[data-page-num="${n}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function pageCrop(page: number): Rect | undefined {
    return doc ? crops[doc.id]?.[page] : undefined;
  }

  function setPageCrop(page: number, r: Rect | undefined): void {
    if (!doc) return;
    crops[doc.id] ??= {};
    if (r) crops[doc.id]![page] = r;
    else delete crops[doc.id]![page];
  }

  function pageBoxes(page: number): Rect[] {
    if (!doc) return [];
    boxes[doc.id] ??= {};
    return (boxes[doc.id]![page] ??= []);
  }

  /** Still-leaking spots from the last "Show matches" (SPEC §8.3), cleared
   *  page by page once a box is drawn there. */
  function pageMatches(page: number): Rect[] {
    return doc && matchHighlights.docId === doc.id ? (matchHighlights.rectsByPage[page] ?? []) : [];
  }

  /** Attach rendering + drawing to one page's canvases. `hasMatch` isn't used
   *  directly: passing it makes Svelte re-run `update()` (and so redraw the
   *  overlay) whenever this page's match-highlight state changes, since
   *  otherwise only `id`/`page`/`tool` changes would trigger it. */
  function pageView(stack: HTMLDivElement, args: { id: string; page: number; tool: Tool; hasMatch: boolean }) {
    const canvas = stack.querySelector("canvas.page") as HTMLCanvasElement;
    const overlay = stack.querySelector("canvas.overlay") as HTMLCanvasElement;
    const octx = overlay.getContext("2d")!;
    let geom: Pick<RenderedPage, "scale" | "originX" | "originY"> = { scale: SCREEN_SCALE, originX: 0, originY: 0 };
    let current = args;
    let start: [number, number] | null = null;
    let drag: Rect | null = null;

    const toPixels = (r: Rect) => [r[0] * geom.scale - geom.originX, r[1] * geom.scale - geom.originY, (r[2] - r[0]) * geom.scale, (r[3] - r[1]) * geom.scale] as const;

    function drawRect(r: Rect) {
      const [x, y, w, h] = toPixels(r);
      octx.fillStyle = "rgba(220, 38, 38, 0.35)";
      octx.strokeStyle = "rgba(220, 38, 38, 0.95)";
      octx.lineWidth = 1.5;
      octx.fillRect(x, y, w, h);
      octx.strokeRect(x, y, w, h);
    }

    function drawMatch(r: Rect) {
      const [x, y, w, h] = toPixels(r);
      octx.fillStyle = "rgba(245, 158, 11, 0.25)";
      octx.strokeStyle = "rgba(245, 158, 11, 0.95)";
      octx.lineWidth = 2;
      octx.setLineDash([5, 3]);
      octx.fillRect(x, y, w, h);
      octx.strokeRect(x, y, w, h);
      octx.setLineDash([]);
    }

    function drawCrop(r: Rect) {
      const [x, y, w, h] = toPixels(r);
      // Dim everything outside the box: that is what gets cut.
      octx.fillStyle = "rgba(0, 0, 0, 0.55)";
      octx.beginPath();
      octx.rect(0, 0, overlay.width, overlay.height);
      octx.rect(x, y, w, h);
      octx.fill("evenodd");
      octx.strokeStyle = "rgba(37, 99, 235, 0.95)";
      octx.lineWidth = 2;
      octx.strokeRect(x, y, w, h);
    }

    function redraw() {
      octx.clearRect(0, 0, overlay.width, overlay.height);
      if (current.tool === "crop") {
        const r = drag ?? pageCrop(current.page);
        if (r) drawCrop(r);
        return;
      }
      for (const r of pageMatches(current.page)) drawMatch(r);
      const list = pageBoxes(current.page);
      const done = burned[current.page] ?? 0;
      list.forEach((r, i) => i >= done && drawRect(r));
      if (drag) drawRect(drag);
    }

    let rendered = false;
    async function render() {
      const r = await renderPage(current.id, current.page, SCREEN_SCALE);
      if (!r) return; // reported by renderPage
      for (const c of [canvas, overlay]) {
        c.width = r.width;
        c.height = r.height;
      }
      canvas.getContext("2d")!.putImageData(new ImageData(r.rgba as Uint8ClampedArray<ArrayBuffer>, r.width, r.height), 0, 0);
      geom = { scale: r.scale, originX: r.originX, originY: r.originY };
      Object.assign(overlay.dataset, { scale: String(r.scale), originX: String(r.originX), originY: String(r.originY) });
      rendered = true;
      redraw();
    }

    // Render lazily, when the page scrolls near the viewport.
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && !rendered) void render();
    }, { rootMargin: "800px" });
    io.observe(stack);

    const toPage = (e: PointerEvent): [number, number] => {
      const b = overlay.getBoundingClientRect();
      const px = Math.min(Math.max(((e.clientX - b.left) * overlay.width) / b.width, 0), overlay.width);
      const py = Math.min(Math.max(((e.clientY - b.top) * overlay.height) / b.height, 0), overlay.height);
      return [(px + geom.originX) / geom.scale, (py + geom.originY) / geom.scale];
    };
    const norm = (a: [number, number], b: [number, number]): Rect => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
    const ignore = (e: PointerEvent) => job.running || !rendered || (e.pointerType === "touch" && !touchDraw) || (e.pointerType === "mouse" && e.button !== 0);

    overlay.addEventListener("pointerdown", (e) => {
      if (ignore(e)) return;
      const [x, y] = toPage(e);
      if (current.tool === "crop") {
        const c = pageCrop(current.page);
        // Clicking inside the box removes it; dragging elsewhere draws a new one.
        if (c && x >= c[0] && x <= c[2] && y >= c[1] && y <= c[3]) {
          setPageCrop(current.page, undefined);
          redraw();
          return;
        }
        start = [x, y];
        overlay.setPointerCapture(e.pointerId);
        e.preventDefault();
        return;
      }
      const list = pageBoxes(current.page);
      const done = burned[current.page] ?? 0;
      const hit = list.findIndex((r, i) => i >= done && x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3]);
      if (hit !== -1) {
        list.splice(hit, 1);
        redraw();
        return;
      }
      start = [x, y];
      overlay.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    overlay.addEventListener("pointermove", (e) => {
      if (!start) return;
      drag = norm(start, toPage(e));
      redraw();
    });
    overlay.addEventListener("pointerup", (e) => {
      if (!start) return;
      const r = norm(start, toPage(e));
      start = null;
      drag = null;
      // Ignore accidental clicks: at least ~2pt in each direction.
      if (r[2] - r[0] > 2 && r[3] - r[1] > 2) {
        if (current.tool === "crop") setPageCrop(current.page, r);
        else {
          pageBoxes(current.page).push(r);
          // A box was drawn here: the match-highlight for this spot has served its purpose.
          if (doc && matchHighlights.docId === doc.id) delete matchHighlights.rectsByPage[current.page];
        }
      }
      redraw();
    });
    overlay.addEventListener("pointercancel", () => {
      start = null;
      drag = null;
      redraw();
    });

    return {
      update(next: { id: string; page: number; tool: Tool; hasMatch: boolean }) {
        const changed = next.id !== current.id;
        current = next;
        if (changed) {
          rendered = false;
          void render();
        } else redraw();
      },
      destroy() {
        io.disconnect();
      },
    };
  }
</script>

{#if doc && shownId}
  <div class={panelHeader}>
    <h2 class={label}>Output</h2>
    <span class="min-w-0 truncate text-sm text-zinc-500" title={doc.name}>{doc.name}{previews[doc.id] ? " · redacted preview" : ""}</span>
    <label class="ml-auto shrink-0 text-sm">
      <span class="sr-only">Go to page</span>
      <input class={[input, "w-36 py-1"]} type="number" min="1" max={doc.pages} placeholder="Go to page" bind:value={jump} onkeydown={(e) => e.key === "Enter" && goTo()} />
    </label>
    {#if tool === "crop"}
      <button id="clearCropBtn" type="button" class="shrink-0 rounded-lg border border-zinc-300 px-3 py-1.5 text-sm font-medium hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-800 dark:hover:bg-zinc-800/60" disabled={job.running || cropped === 0} onclick={clearCrops}>
        Clear crop
      </button>
    {:else}
      <button id="redactBtn" type="button" class="shrink-0 rounded-lg bg-red-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-40" disabled={job.running || pending <= 0} onclick={applyRedactions}>
        Apply redactions{pending > 0 ? ` (${pending})` : ""}
      </button>
    {/if}
  </div>

  <div id="canvasPanel" bind:this={container} class="min-h-0 flex-1 overflow-auto bg-zinc-50 p-6 dark:bg-zinc-950/60">
    <p class="mb-4 text-center text-xs text-zinc-500">
      {tool === "crop"
        ? "Drag to choose what to keep. Drag again to replace the box, or click inside it to remove it."
        : "Drag over anything to remove it. Click a box to delete it before applying."}
    </p>
    <div class="flex flex-col items-center gap-6">
      {#each Array.from({ length: doc.pages }, (_, i) => i) as page (page)}
        <div class="w-full max-w-3xl scroll-mt-4" data-page-num={page + 1}>
          <div class="mb-1.5 font-mono text-[11px] tracking-wider text-zinc-500 uppercase">Page {page + 1} / {doc.pages}</div>
          <div
            class="relative overflow-hidden rounded-md bg-white shadow-lg ring-1 ring-black/5 dark:ring-white/10"
            use:pageView={{ id: shownId, page, tool, hasMatch: pageMatches(page).length > 0 }}
          >
            <!-- Letter-size placeholder until rendered, so the layout barely moves as pages load. -->
            <canvas class="page block h-auto min-h-8 w-full" width="612" height="792"></canvas>
            <canvas class="overlay absolute inset-0 h-full w-full cursor-crosshair" aria-label={tool === "crop" ? `Page ${page + 1}: drag to draw the crop box` : `Page ${page + 1}: drag to draw a redaction box`}></canvas>
          </div>
        </div>
      {/each}
    </div>
  </div>
{:else}
  <div class={panelHeader}><h2 class={label}>Output</h2></div>
  <p class="p-6 text-sm text-zinc-500">Select a file to {tool === "crop" ? "crop" : "redact"}.</p>
{/if}
