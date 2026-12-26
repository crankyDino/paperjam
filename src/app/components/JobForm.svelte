<script lang="ts">
  // Operations (toggle on/off; the enforced order and conflicts are shown),
  // per-op settings, and Run. Passwords live only in this form's fields: read
  // on submit, passed straight to the job, then cleared (SPEC §6.3).
  import type { OpName, Permission, SplitOptions } from "../../contracts.ts";
  import { runJob, status } from "../actions.svelte.ts";
  import { activeDoc, boxCount, cropCount, modeDocs } from "../state/docs.svelte.ts";
  import { app } from "../state/mode.svelte.ts";
  import { job, MODE_OPS, opLabel, pipeline, plan, settings } from "../state/pipeline.svelte.ts";
  import { badge, input, label, primary } from "../ui.ts";
  import Segmented from "./Segmented.svelte";

  const HINTS: Record<OpName, string> = {
    redact: "Remove what's under boxes",
    merge: "Combine open files",
    split: "One file into several",
    compress: "Make the file smaller",
    encrypt: "Add a password",
    decrypt: "Remove a password",
    rasterise: "Save pages as image files",
    crop: "Cut each image to a box",
    scrub: "Remove EXIF and other metadata",
  };
  /** Image mode words these differently. */
  const IMAGE_HINTS: Partial<Record<OpName, string>> = { merge: "Combine images into one PDF", compress: "Make the images smaller" };
  const hint = (op: OpName) => (app.mode === "image" ? (IMAGE_HINTS[op] ?? HINTS[op]) : HINTS[op]);
  const isImage = $derived(app.mode === "image");
  const ops = $derived(MODE_OPS[app.mode]);
  const MAX_SIDES: [number, string][] = [[0, "No limit"], [4096, "4096 px"], [2048, "2048 px"], [1600, "1600 px"], [1024, "1024 px"]];
  const canWebp = typeof OffscreenCanvas !== "undefined";
  const PERMISSIONS: [Permission, string][] = [
    ["print", "Print"],
    ["copy", "Copy text"],
    ["modify", "Edit"],
    ["annotate", "Comment"],
  ];

  const current = $derived(plan());
  const has = (op: OpName) => pipeline.ops.includes(op);
  const active = $derived(activeDoc());
  const boxes = $derived(active ? boxCount(active.id) : 0);
  const cropped = $derived(active ? cropCount(active.id) : 0);
  const openImages = $derived(modeDocs().length);
  const canRun = $derived(status.engine === "ready" && current.ok && !job.running && modeDocs().some((d) => d.status === "ready"));
  const merging = $derived(has("merge"));
  const BOX_OPS: OpName[] = ["crop", "redact"];

  let form: HTMLFormElement;

  function toggle(op: OpName) {
    if (has(op)) pipeline.ops.splice(pipeline.ops.indexOf(op), 1);
    else pipeline.ops.push(op);
  }

  function togglePermission(p: Permission) {
    const list = settings.encrypt.permissions;
    if (list.includes(p)) list.splice(list.indexOf(p), 1);
    else list.push(p);
  }

  const splitBy = {
    get: () => settings.split.by,
    set: (by: SplitOptions["by"]) => {
      settings.split = by === "ranges" ? { by, ranges: "1-" } : by === "every" ? { by, n: 2 } : { by: "page" };
    },
  };

  function onSubmit(e: SubmitEvent) {
    e.preventDefault();
    const data = new FormData(form);
    const secrets = {
      userPassword: String(data.get("userPassword") ?? ""),
      ownerPassword: String(data.get("ownerPassword") ?? ""),
    };
    for (const el of form.querySelectorAll<HTMLInputElement>('input[type="password"]')) el.value = "";
    void runJob(secrets);
  }

  const section = "flex flex-col gap-3 border-b border-zinc-200 p-5 dark:border-zinc-800";
  const note = "text-xs leading-relaxed text-zinc-500";
  const chip = "rounded-lg border px-3 py-2 text-left text-sm transition-colors";
  const chipOn = "border-zinc-400 bg-zinc-100 text-zinc-900 dark:border-zinc-500 dark:bg-zinc-800 dark:text-white";
  const chipOff = "border-zinc-200 text-zinc-600 hover:border-zinc-300 hover:text-zinc-900 dark:border-zinc-800 dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:text-zinc-100";
</script>

<form bind:this={form} onsubmit={onSubmit} class="flex flex-col" autocomplete="off">
  <section aria-labelledby="ops-h" class={section}>
    <h3 id="ops-h" class={label}>Operations</h3>
    <div role="group" aria-labelledby="ops-h" class="grid grid-cols-2 gap-2">
      {#each ops as op (op)}
        <button type="button" class={[chip, has(op) ? chipOn : chipOff]} aria-pressed={has(op)} data-op-label={opLabel(op)} onclick={() => toggle(op)}>
          <span class="flex items-center gap-2 font-medium">
            <span class={["size-1.5 rounded-full", has(op) ? "bg-accent-500" : "bg-zinc-300 dark:bg-zinc-700"]} aria-hidden="true"></span>
            {opLabel(op)}
          </span>
          <span class="mt-0.5 block text-xs text-zinc-500">{hint(op)}</span>
        </button>
      {/each}
    </div>
    {#if current.ok}
      <p class="font-mono text-xs text-zinc-500" data-testid="run-order">Runs as: {current.steps.map((s) => opLabel(s.op)).join(" → ")}</p>
    {:else}
      <p class="text-sm text-red-700 dark:text-red-400" role="alert"><span aria-hidden="true">✗ </span>{current.reason}</p>
    {/if}
    {#if BOX_OPS.some(has) && modeDocs().length > 1}
      <p class={note}>{has("crop") ? "Crop" : "Redaction"} runs on the selected file{active ? ` (${active.name})` : ""}.</p>
    {:else if isImage && !BOX_OPS.some(has) && openImages > 1 && !merging}
      <p class={note}>Runs on all {openImages} open images.</p>
    {/if}
  </section>

  {#if has("redact")}
    <fieldset class={section}>
      <div class="flex items-center justify-between">
        <legend class={label}>Redact</legend>
        <span class={badge} data-testid="box-count">{boxes} box{boxes === 1 ? "" : "es"}</span>
      </div>
      {#if isImage}
        <Segmented
          name="imageRedactMode"
          label="Redaction mode"
          options={[
            { value: "flatten", label: "Rebuild image" },
            { value: "true", label: "Keep file as is" },
          ]}
          bind:value={settings.imageRedact.mode}
        />
        <p class={note}>
          {settings.imageRedact.mode === "flatten"
            ? "Blacks out each box, then rebuilds the whole image from what you see, so nothing of the old picture is left behind."
            : "Blacks out the pixels under each box and leaves the rest of the picture data as it was."}
        </p>
      {:else}
        <Segmented
          name="redactMode"
          label="Redaction mode"
          options={[
            { value: "true", label: "True redaction" },
            { value: "flatten", label: "Flatten to images" },
          ]}
          bind:value={settings.redact.mode}
        />
        <p class={note}>
          {settings.redact.mode === "true"
            ? "Removes what's under each box. The rest stays real, searchable text."
            : "Every page becomes a picture. No text survives, and the file isn't searchable."}
        </p>
      {/if}
    </fieldset>
  {/if}

  {#if has("crop")}
    <fieldset class={section}>
      <div class="flex items-center justify-between">
        <legend class={label}>Crop</legend>
        <span class={badge} data-testid="crop-count">{cropped} box{cropped === 1 ? "" : "es"}</span>
      </div>
      <Segmented
        name="cropMode"
        label="Crop mode"
        options={[
          { value: "true", label: "Remove cropped area" },
          { value: "hide", label: "Hide only" },
        ]}
        bind:value={settings.crop.mode}
      />
      <p class={note}>
        {settings.crop.mode === "true"
          ? "Draw one box on the image. Everything outside it is deleted from the file."
          : "Only changes what's shown. The rest of the picture stays in the file and can be got back."}
      </p>
    </fieldset>
  {/if}

  {#if has("merge")}
    <fieldset class={section}>
      <legend class={label}>{isImage ? "Merge to PDF" : "Merge"}</legend>
      <p class={note}>Uses the page order, rotation and deletions from the <strong>Pages</strong> sidebar.</p>
      {#if isImage}
        <Segmented
          name="pageSize"
          label="Page size"
          options={[
            { value: "fit", label: "Fit image" },
            { value: "a4", label: "A4" },
            { value: "letter", label: "Letter" },
          ]}
          bind:value={settings.imageMerge.pageSize}
        />
        {#if settings.imageMerge.pageSize !== "fit"}
          <Segmented
            name="pageFit"
            label="Image fit"
            options={[
              { value: "contain", label: "Whole image" },
              { value: "cover", label: "Fill page" },
            ]}
            bind:value={settings.imageMerge.fit}
          />
          <label class="flex flex-col gap-2 text-sm">
            <span class="flex items-center justify-between"><span class="text-zinc-500">Margin</span><span class={badge}>{settings.imageMerge.margin} pt</span></span>
            <input type="range" min="0" max="120" step="6" class="accent-zinc-900 dark:accent-white" bind:value={settings.imageMerge.margin} aria-label="Margin (points)" />
          </label>
        {/if}
      {/if}
    </fieldset>
  {/if}

  {#if has("split")}
    <fieldset class={section}>
      <legend class={label}>Split</legend>
      <Segmented
        name="splitBy"
        label="Split by"
        options={[
          { value: "ranges", label: "Ranges" },
          { value: "every", label: "Every N" },
          { value: "page", label: "Per page" },
        ]}
        bind:value={splitBy.get, splitBy.set}
      />
      {#if settings.split.by === "ranges"}
        <label class="flex flex-col gap-1.5 text-sm">
          <span class="text-zinc-500">Page ranges</span>
          <input class={[input, "font-mono"]} name="ranges" bind:value={settings.split.ranges} placeholder="1-3,5,7-" />
        </label>
      {:else if settings.split.by === "every"}
        <label class="flex flex-col gap-1.5 text-sm">
          <span class="text-zinc-500">Pages per file</span>
          <input class={[input, "font-mono"]} type="number" min="1" bind:value={settings.split.n} />
        </label>
      {/if}
    </fieldset>
  {/if}

  {#if has("compress") && isImage}
    <fieldset class={section}>
      <legend class={label}>Compress images</legend>
      <label class="flex flex-col gap-2 text-sm">
        <span class="flex items-center justify-between"><span class="text-zinc-500">Quality</span><span class={badge}>{Math.round(settings.imageCompress.quality * 100)}%</span></span>
        <input type="range" min="0.3" max="1" step="0.05" class="accent-zinc-900 dark:accent-white" bind:value={settings.imageCompress.quality} aria-label="Quality" />
      </label>
      <label class="flex flex-col gap-1.5 text-sm">
        <span class="text-zinc-500">Longest side</span>
        <select class={input} bind:value={settings.imageCompress.maxSide} aria-label="Longest side">
          {#each MAX_SIDES as [value, text] (value)}<option {value}>{text}</option>{/each}
        </select>
      </label>
      <p class={note}>Pictures are shrunk to the longest side and re-saved as JPEG at this quality. Transparency is kept.</p>
    </fieldset>
  {:else if has("compress")}
    <fieldset class={section}>
      <legend class={label}>Compress</legend>
      <Segmented
        name="compressPreset"
        label="Compression preset"
        options={[
          { value: "lossless", label: "Lossless" },
          { value: "balanced", label: "Balanced" },
          { value: "small", label: "Small" },
        ]}
        bind:value={settings.compress.preset}
      />
      <p class={note}>
        {settings.compress.preset === "lossless"
          ? "Rewrites the file more efficiently. Nothing changes in quality."
          : settings.compress.preset === "balanced"
            ? "Also shrinks images to at most 150 dpi."
            : "Also shrinks images to at most 96 dpi. Smallest file."}
      </p>
    </fieldset>
  {/if}

  {#if has("rasterise")}
    <fieldset class={section}>
      <legend class={label}>Rasterise</legend>
      <label class="flex flex-col gap-2 text-sm">
        <span class="flex items-center justify-between"><span class="text-zinc-500">Resolution</span><span class={badge}>{settings.rasterise.dpi} dpi</span></span>
        <input type="range" min="72" max="300" step="6" class="accent-zinc-900 dark:accent-white" bind:value={settings.rasterise.dpi} aria-label="Resolution (dpi)" />
      </label>
      <Segmented
        name="rasteriseFormat"
        label="Image format"
        options={[
          { value: "jpeg", label: "JPEG" },
          { value: "png", label: "PNG" },
        ]}
        bind:value={settings.rasterise.format}
      />
      <p class={note}>Downloads an image file per page (several download as one zip). Nothing can run after it.</p>
      <p class="text-xs text-amber-700 dark:text-amber-400">The output is images only: not searchable, and text can't be copied.</p>
    </fieldset>
  {/if}

  {#if has("encrypt")}
    <fieldset class={section}>
      <legend class={label}>Encrypt · AES-256</legend>
      <label class="flex flex-col gap-1.5 text-sm">
        <span class="text-zinc-500">Password to open (optional)</span>
        <input class={input} type="password" name="userPassword" autocomplete="new-password" />
      </label>
      <label class="flex flex-col gap-1.5 text-sm">
        <span class="text-zinc-500">Owner password (required)</span>
        <input class={input} type="password" name="ownerPassword" autocomplete="new-password" required />
      </label>
      <span class="text-xs text-zinc-500">Allow without the owner password</span>
      <div class="grid grid-cols-2 gap-2">
        {#each PERMISSIONS as [p, text] (p)}
          {@const on = settings.encrypt.permissions.includes(p)}
          <button type="button" class={[chip, "py-1.5 text-center", on ? chipOn : chipOff]} aria-pressed={on} onclick={() => togglePermission(p)}>{text}</button>
        {/each}
      </div>
    </fieldset>
  {/if}

  {#if has("decrypt")}
    <section class={section}>
      <h3 class={label}>Remove password</h3>
      <p class={note}>Saves the file without encryption. You'll be asked for the owner password if it's needed.</p>
    </section>
  {/if}

  {#if has("scrub")}
    <section class={section}>
      <h3 class={label}>Scrub metadata</h3>
      <p class={note}>Removes EXIF, GPS, comments and thumbnails from every image, and the document's own metadata. Pictures are not changed.</p>
    </section>
  {/if}

  {#if isImage && !merging}
    <fieldset class={section}>
      <legend class={label}>Save as</legend>
      <Segmented
        name="exportFormat"
        label="Image format"
        options={[
          { value: "png", label: "PNG" },
          { value: "jpeg", label: "JPEG" },
          ...(canWebp ? [{ value: "webp", label: "WebP" }] : []),
        ]}
        bind:value={settings.imageExport.format}
      />
      {#if settings.imageExport.format !== "png"}
        <label class="flex flex-col gap-2 text-sm">
          <span class="flex items-center justify-between"><span class="text-zinc-500">Quality</span><span class={badge}>{Math.round(settings.imageExport.quality * 100)}%</span></span>
          <input type="range" min="0.3" max="1" step="0.05" class="accent-zinc-900 dark:accent-white" bind:value={settings.imageExport.quality} aria-label="Export quality" />
        </label>
      {/if}
      <p class={note}>Several images download as one zip. Saved files carry no metadata.</p>
    </fieldset>
  {/if}

  <div class="p-5">
    <button id="exportBtn" type="submit" class={[primary, "w-full py-2.5"]} disabled={!canRun}>
      {job.running ? `Working… ${Math.round(job.progress * 100)}%` : "Run and download"}
    </button>
  </div>
</form>
