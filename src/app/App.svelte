<script lang="ts">
  import { openFiles, panels, status } from "./actions.svelte.ts";
  import DownloadBar from "./components/DownloadBar.svelte";
  import FatalDialog from "./components/FatalDialog.svelte";
  import FileTray from "./components/FileTray.svelte";
  import JobForm from "./components/JobForm.svelte";
  import LogsPanel from "./components/LogsPanel.svelte";
  import PageGrid from "./components/PageGrid.svelte";
  import PasswordDialog from "./components/PasswordDialog.svelte";
  import RedactCanvas from "./components/RedactCanvas.svelte";
  import ReportPanel from "./components/ReportPanel.svelte";
  import SettingsPanel from "./components/SettingsPanel.svelte";
  import Toaster from "./components/Toaster.svelte";
  import { docs, ui } from "./state/docs.svelte.ts";
  import { job } from "./state/pipeline.svelte.ts";

  const touch = $state({ draw: true });
  let dragOver = $state(false);

  const statusText = $derived(
    status.engine === "starting"
      ? "Starting the PDF engine…"
      : status.engine === "failed"
        ? "The PDF engine couldn't start."
        : job.running
          ? `Working${job.op ? `: ${job.op}` : ""}… ${Math.round(job.progress * 100)}%`
          : docs.length
            ? `${docs.length} file${docs.length === 1 ? "" : "s"} open. Nothing leaves this device.`
            : "Ready. Choose a PDF to begin.",
  );

  function onDrop(e: DragEvent) {
    e.preventDefault();
    dragOver = false;
    if (e.dataTransfer?.files.length) void openFiles(e.dataTransfer.files);
  }
</script>

<div class={["flex h-full flex-col bg-zinc-100 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100", !touch.draw && "scroll-mode"]}>
  <header class="flex items-center gap-3 border-b border-zinc-200 bg-white px-4 py-2 dark:border-zinc-800 dark:bg-zinc-900">
    <h1 class="text-lg font-semibold tracking-tight">paperjam</h1>
    <p id="status" class="min-w-0 flex-1 truncate text-sm text-zinc-600 dark:text-zinc-400" aria-live="polite">{statusText}</p>
    <button
      type="button"
      class="rounded-md px-2 py-1 text-sm hover:bg-zinc-100 lg:hidden dark:hover:bg-zinc-800"
      aria-pressed={touch.draw}
      onclick={() => (touch.draw = !touch.draw)}>{touch.draw ? "Touch: Draw" : "Touch: Scroll"}</button
    >
    <button type="button" class="rounded-md px-2 py-1 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" onclick={() => (panels.logs = true)}>Logs</button>
    <button type="button" class="rounded-md px-2 py-1 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" onclick={() => (panels.settings = true)}>Settings</button>
  </header>

  <div class="flex min-h-0 flex-1 flex-col lg:flex-row">
    <aside class="flex w-full shrink-0 flex-col gap-4 overflow-y-auto border-zinc-200 p-4 lg:w-96 lg:border-r dark:border-zinc-800">
      <FileTray />
      <JobForm />
      <ReportPanel />
      <DownloadBar />
    </aside>

    <main
      id="canvasPanel"
      class={["relative min-h-0 flex-1 overflow-auto p-4", dragOver && "bg-accent-50 dark:bg-zinc-900"]}
      ondragover={(e) => {
        e.preventDefault();
        dragOver = true;
      }}
      ondragleave={() => (dragOver = false)}
      ondrop={onDrop}
    >
      {#if docs.length === 0}
        <label
          id="dropzone"
          for="fileInput"
          class="mx-auto mt-16 flex max-w-lg cursor-pointer flex-col items-center gap-2 rounded-card border-2 border-dashed border-zinc-300 bg-white p-12 text-center dark:border-zinc-700 dark:bg-zinc-900"
        >
          <span class="text-lg font-medium">Select or drag &amp; drop PDFs</span>
          <span class="text-sm text-zinc-600 dark:text-zinc-400">Nothing is uploaded. Everything happens in this browser tab.</span>
        </label>
      {:else}
        <div class="mb-3 flex gap-1" role="tablist" aria-label="View">
          {#each [["redact", "Redact"], ["pages", "Pages"]] as [id, label] (id)}
            <button
              type="button"
              role="tab"
              aria-selected={ui.view === id}
              class={[
                "rounded-md px-3 py-1.5 text-sm font-medium",
                ui.view === id ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900" : "hover:bg-zinc-200 dark:hover:bg-zinc-800",
              ]}
              onclick={() => (ui.view = id as "redact" | "pages")}>{label}</button
            >
          {/each}
        </div>
        {#if ui.view === "redact"}
          <RedactCanvas touchDraw={touch.draw} />
        {:else}
          <PageGrid />
        {/if}
      {/if}
    </main>
  </div>

  <Toaster />
  <LogsPanel />
  <SettingsPanel />
  <PasswordDialog />
  <FatalDialog />
</div>
