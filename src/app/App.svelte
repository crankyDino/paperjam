<script lang="ts">
  import { openFiles, panels, status, switchMode } from "./actions.svelte.ts";
  import DownloadBar from "./components/DownloadBar.svelte";
  import FatalDialog from "./components/FatalDialog.svelte";
  import FileTray from "./components/FileTray.svelte";
  import JobForm from "./components/JobForm.svelte";
  import LogsPanel from "./components/LogsPanel.svelte";
  import PageGrid from "./components/PageGrid.svelte";
  import PasswordDialog from "./components/PasswordDialog.svelte";
  import RedactCanvas from "./components/RedactCanvas.svelte";
  import Segmented from "./components/Segmented.svelte";
  import ReportPanel from "./components/ReportPanel.svelte";
  import SettingsPanel from "./components/SettingsPanel.svelte";
  import Toaster from "./components/Toaster.svelte";
  import { modeDocs } from "./state/docs.svelte.ts";
  import { app, type Mode } from "./state/mode.svelte.ts";
  import { job, resetPipeline } from "./state/pipeline.svelte.ts";
  import { label, panel, panelHeader, primary } from "./ui.ts";

  const touch = $state({ draw: true });
  let dragOver = $state(false);

  const isImage = $derived(app.mode === "image");
  const shown = $derived(modeDocs());
  const noun = $derived(isImage ? "image" : "PDF");
  const modeBinding = { get: () => app.mode, set: (m: Mode) => switchMode(m) };

  const statusText = $derived(
    status.engine === "starting"
      ? "Starting the engine…"
      : status.engine === "failed"
        ? "The engine couldn't start."
        : job.running
          ? `Working${job.op ? `: ${job.op}` : ""}… ${Math.round(job.progress * 100)}%`
          : shown.length
            ? `${shown.length} file${shown.length === 1 ? "" : "s"} open. Nothing leaves this device.`
            : `Ready. Choose ${isImage ? "an image" : "a PDF"} to begin.`,
  );

  const ghost = "rounded-lg px-3 py-1.5 text-sm text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/60 dark:hover:text-white";

  function onDrop(e: DragEvent) {
    e.preventDefault();
    dragOver = false;
    if (e.dataTransfer?.files.length) void openFiles(e.dataTransfer.files);
  }
</script>

<svelte:window
  ondragover={(e) => {
    if (!e.dataTransfer?.types.includes("Files")) return; // e.g. a page tile being reordered
    e.preventDefault();
    dragOver = true;
  }}
  ondragleave={(e) => {
    if (!e.relatedTarget) dragOver = false; // left the window
  }}
  ondrop={onDrop}
/>

<div class={["flex h-full flex-col bg-zinc-100 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100", !touch.draw && "scroll-mode"]}>
  <header class="shrink-0 border-b border-zinc-200 dark:border-zinc-800/80">
    <div class="mx-auto flex h-16 max-w-[110rem] items-center gap-4 px-6">
      <div class="flex items-center gap-2.5">
        <span class="flex size-8 items-center justify-center rounded-lg border border-zinc-300 dark:border-zinc-700" aria-hidden="true">
          <svg viewBox="0 0 24 24" class="size-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round">
            <path d="M6 3h8l4 4v14H6z" />
            <path d="M9 12h6" stroke-width="3" />
          </svg>
        </span>
        <h1 class="text-[15px] font-semibold tracking-tight">paperjam</h1>
      </div>
      <p id="status" class="min-w-0 flex-1 truncate text-center text-sm text-zinc-500" aria-live="polite">{statusText}</p>
      <nav class="flex items-center gap-1" aria-label="App">
        <button type="button" class={[ghost, "lg:hidden"]} aria-pressed={touch.draw} onclick={() => (touch.draw = !touch.draw)}>{touch.draw ? "Touch: Draw" : "Touch: Scroll"}</button>
        <button type="button" class={ghost} onclick={() => (panels.logs = true)}>Logs</button>
        <button type="button" class={ghost} onclick={() => (panels.settings = true)}>Settings</button>
        <label for="fileInput" class={[primary, "ml-2 cursor-pointer", status.engine !== "ready" && "pointer-events-none opacity-40"]}>Open {isImage ? "images" : "PDF"}</label>
      </nav>
    </div>
  </header>

  <div class="mx-auto flex min-h-0 w-full max-w-[110rem] flex-1 flex-col gap-6 overflow-y-auto p-6 lg:flex-row lg:overflow-hidden">
    <!-- Controls -->
    <section aria-label="Controls" class={[panel, "flex w-full shrink-0 flex-col overflow-hidden lg:w-[26rem]"]}>
      <div class={panelHeader}>
        <h2 class={label}>Controls</h2>
        <button type="button" class="ml-auto text-sm text-accent-500 hover:text-accent-600" onclick={resetPipeline}>Reset all</button>
      </div>
      <div class="shrink-0 border-b border-zinc-200 px-5 py-3 dark:border-zinc-800">
        <Segmented name="mode" label="Toolkit" options={[{ value: "pdf", label: "PDF" }, { value: "image", label: "Image" }]} bind:value={modeBinding.get, modeBinding.set} />
      </div>
      <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <FileTray />
        <JobForm />
        <ReportPanel />
        <DownloadBar />
      </div>
    </section>

    <!-- Output: the document, with its pages in a sidebar on the right -->
    <section aria-label="Output" class={[panel, "flex min-h-[32rem] min-w-0 flex-1 flex-col overflow-hidden", dragOver && "ring-2 ring-accent-500"]}>
      {#if shown.length === 0}
        <div class={panelHeader}><h2 class={label}>Output</h2></div>
        <div id="dropzone" class="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
          <span class="mb-2 flex size-16 items-center justify-center rounded-2xl border border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950" aria-hidden="true">
            <svg viewBox="0 0 24 24" class="size-7 text-zinc-400" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round">
              <path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4" /><path d="M9 13h6M9 16.5h4" />
            </svg>
          </span>
          <p class="text-lg font-semibold">No {noun} yet.</p>
          <p class="text-sm text-zinc-500">Open or drop {isImage ? "images" : "PDFs"} to get started. Nothing is uploaded: everything happens in this browser tab.</p>
          <label for="fileInput" class={["mt-2 cursor-pointer rounded-full border border-zinc-300 px-5 py-2 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800/60", status.engine !== "ready" && "pointer-events-none opacity-40"]}>Choose {noun}</label>
        </div>
      {:else}
        <div class="flex min-h-0 flex-1 flex-col md:flex-row">
          <div class="flex min-h-0 min-w-0 flex-1 flex-col">
            <RedactCanvas touchDraw={touch.draw} />
          </div>
          <aside aria-label="Pages" class="flex max-h-64 shrink-0 flex-col border-t border-zinc-200 md:max-h-none md:w-60 md:border-t-0 md:border-l dark:border-zinc-800">
            <PageGrid />
          </aside>
        </div>
      {/if}
    </section>
  </div>

  <Toaster />
  <LogsPanel />
  <SettingsPanel />
  <PasswordDialog />
  <FatalDialog />
</div>
