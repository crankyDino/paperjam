<script lang="ts">
  // Pipeline (add/remove ops, enforced order, conflicts) + per-op settings
  // + Run. Passwords live only in this form's fields: read on submit, passed
  // straight to the job, then cleared (SPEC §6.3).
  import type { OpName, Permission } from "../../contracts.ts";
  import { runJob, status } from "../actions.svelte.ts";
  import { activeDoc, boxCount, docs } from "../state/docs.svelte.ts";
  import { job, OP_LABELS, pipeline, plan, settings } from "../state/pipeline.svelte.ts";

  const ALL_OPS: OpName[] = ["merge", "split", "redact", "rasterise", "compress", "encrypt", "decrypt"];
  const current = $derived(plan());
  const available = $derived(ALL_OPS.filter((op) => !pipeline.ops.includes(op)));
  const has = (op: OpName) => pipeline.ops.includes(op);
  const active = $derived(activeDoc());
  const canRun = $derived(status.engine === "ready" && current.ok && !job.running && docs.some((d) => d.status === "ready"));

  let adding = $state("");
  let form: HTMLFormElement;

  function add() {
    if (adding) pipeline.ops.push(adding as OpName);
    adding = "";
  }

  function remove(op: OpName) {
    pipeline.ops.splice(pipeline.ops.indexOf(op), 1);
  }

  function togglePermission(p: Permission, on: boolean) {
    const list = settings.encrypt.permissions;
    if (on && !list.includes(p)) list.push(p);
    if (!on) list.splice(list.indexOf(p), 1);
  }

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

  const field = "mt-1 w-full rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-950";
  const legend = "mb-1 text-sm font-medium";
</script>

<form bind:this={form} onsubmit={onSubmit} class="flex flex-col gap-4" autocomplete="off">
  <section aria-labelledby="ops-h" class="rounded-card bg-white p-4 shadow-sm dark:bg-zinc-900">
    <h2 id="ops-h" class="mb-2 font-semibold">Operations</h2>
    <ul class="flex flex-wrap gap-1.5" aria-label="Chosen operations">
      {#each pipeline.ops as op (op)}
        <li class="flex items-center gap-1 rounded-full bg-zinc-100 py-0.5 pr-1 pl-3 text-sm dark:bg-zinc-800">
          {OP_LABELS[op]}
          <button type="button" class="rounded-full px-1.5 hover:bg-zinc-300 dark:hover:bg-zinc-600" aria-label={`Remove ${OP_LABELS[op]}`} onclick={() => remove(op)}>✕</button>
        </li>
      {/each}
    </ul>
    {#if available.length}
      <div class="mt-2 flex gap-2">
        <label class="sr-only" for="addOp">Add operation</label>
        <select id="addOp" class={field} bind:value={adding} onchange={add}>
          <option value="">Add operation…</option>
          {#each available as op (op)}
            <option value={op}>{OP_LABELS[op]}</option>
          {/each}
        </select>
      </div>
    {/if}
    {#if current.ok}
      <p class="mt-2 text-xs text-zinc-600 dark:text-zinc-400" data-testid="run-order">
        Runs as: {current.steps.map((s) => OP_LABELS[s.op]).join(" → ")}
      </p>
    {:else}
      <p class="mt-2 text-sm text-red-700 dark:text-red-400" role="alert"><span aria-hidden="true">✗ </span>{current.reason}</p>
    {/if}
    {#if has("redact") && !has("merge") && docs.length > 1}
      <p class="mt-2 text-xs text-zinc-600 dark:text-zinc-400">Runs on the selected file{active ? ` (${active.name})` : ""}.</p>
    {/if}
  </section>

  {#if pipeline.ops.length}
    <section aria-labelledby="settings-h" class="flex flex-col gap-4 rounded-card bg-white p-4 shadow-sm dark:bg-zinc-900">
      <h2 id="settings-h" class="font-semibold">Settings</h2>

      {#if has("redact")}
        <fieldset>
          <legend class={legend}>Redact {active ? `· ${boxCount(active.id)} box${boxCount(active.id) === 1 ? "" : "es"}` : ""}</legend>
          <label class="flex gap-2 text-sm"
            ><input type="radio" name="redactMode" value="true" bind:group={settings.redact.mode} />
            <span><strong>True redaction</strong> — removes what's under each box; the rest stays real, searchable text.</span></label
          >
          <label class="mt-1 flex gap-2 text-sm"
            ><input type="radio" name="redactMode" value="flatten" bind:group={settings.redact.mode} />
            <span><strong>Flatten to images</strong> — every page becomes a picture. No text survives. Not searchable.</span></label
          >
        </fieldset>
      {/if}

      {#if has("merge")}
        <p class="text-sm"><strong>Merge</strong> uses the page order, rotation and deletions from the <em>Pages</em> view.</p>
      {/if}

      {#if has("split")}
        <fieldset>
          <legend class={legend}>Split</legend>
          <select class={field} aria-label="Split by" value={settings.split.by} onchange={(e) => {
            const by = e.currentTarget.value;
            settings.split = by === "ranges" ? { by, ranges: "1-" } : by === "every" ? { by, n: 1 } : { by: "page" };
          }}>
            <option value="ranges">By page ranges</option>
            <option value="every">Every N pages</option>
            <option value="page">One file per page</option>
          </select>
          {#if settings.split.by === "ranges"}
            <label class="mt-2 block text-sm">Ranges <input class={field} name="ranges" bind:value={settings.split.ranges} placeholder="1-3,5,7-" /></label>
          {:else if settings.split.by === "every"}
            <label class="mt-2 block text-sm">Pages per file <input class={field} type="number" min="1" bind:value={settings.split.n} /></label>
          {/if}
        </fieldset>
      {/if}

      {#if has("rasterise")}
        <fieldset>
          <legend class={legend}>Rasterise</legend>
          <p class="mb-1 text-xs text-amber-800 dark:text-amber-300">The output is images only: not searchable, text can't be copied.</p>
          <label class="block text-sm">Resolution (dpi) <input class={field} type="number" min="36" max="600" bind:value={settings.rasterise.dpi} /></label>
          <label class="mt-1 block text-sm"
            >Format
            <select class={field} bind:value={settings.rasterise.format}><option value="jpeg">JPEG (smaller)</option><option value="png">PNG (lossless)</option></select>
          </label>
        </fieldset>
      {/if}

      {#if has("compress")}
        <fieldset>
          <legend class={legend}>Compress</legend>
          <select class={field} aria-label="Compression preset" bind:value={settings.compress.preset}>
            <option value="lossless">Lossless — no quality change</option>
            <option value="balanced">Balanced — images up to 150 dpi</option>
            <option value="small">Small — images up to 96 dpi</option>
          </select>
        </fieldset>
      {/if}

      {#if has("encrypt")}
        <fieldset>
          <legend class={legend}>Encrypt (AES-256)</legend>
          <label class="block text-sm">Password to open (optional) <input class={field} type="password" name="userPassword" autocomplete="new-password" /></label>
          <label class="mt-1 block text-sm">Owner password (required) <input class={field} type="password" name="ownerPassword" autocomplete="new-password" required /></label>
          <div class="mt-2 text-sm">Allow without the owner password:</div>
          <div class="mt-1 flex flex-wrap gap-3 text-sm">
            {#each [["print", "Print"], ["copy", "Copy text"], ["modify", "Edit"], ["annotate", "Comment"]] as [p, label] (p)}
              <label class="flex items-center gap-1"
                ><input
                  type="checkbox"
                  checked={settings.encrypt.permissions.includes(p as Permission)}
                  onchange={(e) => togglePermission(p as Permission, e.currentTarget.checked)}
                />{label}</label
              >
            {/each}
          </div>
        </fieldset>
      {/if}

      {#if has("decrypt")}
        <p class="text-sm"><strong>Remove password</strong> saves the file without encryption. You'll be asked for the owner password if it's needed.</p>
      {/if}
    </section>
  {/if}

  <button id="exportBtn" type="submit" class="rounded-md bg-accent-600 px-4 py-2 font-medium text-white hover:bg-accent-700 disabled:opacity-50" disabled={!canRun}>
    {job.running ? `Working… ${Math.round(job.progress * 100)}%` : "Run and download"}
  </button>
</form>
