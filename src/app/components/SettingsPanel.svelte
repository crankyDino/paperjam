<script lang="ts">
  import { panels } from "../actions.svelte.ts";
  import { logSettings, updateLogSettings } from "../state/logs.svelte.ts";
  import Modal from "./Modal.svelte";
</script>

<Modal open={panels.settings} title="Settings" onclose={() => (panels.settings = false)}>
  <fieldset class="flex flex-col gap-2">
    <legend class="mb-1 font-medium">Logging</legend>
    <label class="flex items-center gap-2 text-sm"
      ><input type="checkbox" checked={logSettings.enabled} onchange={(e) => updateLogSettings({ enabled: e.currentTarget.checked })} /> Keep a log (errors still show as messages when off)</label
    >
    <label class="flex items-center gap-2 text-sm"
      ><input type="checkbox" checked={logSettings.verbose} onchange={(e) => updateLogSettings({ verbose: e.currentTarget.checked })} /> Verbose (debug entries and stack traces, with paths removed)</label
    >
    <label class="flex items-center gap-2 text-sm"
      >Keep the last
      <input
        type="number"
        min="50"
        max="100000"
        class="w-24 rounded-md border border-zinc-300 bg-white px-2 py-1 dark:border-zinc-700 dark:bg-zinc-950"
        value={logSettings.maxEntries}
        onchange={(e) => {
          const n = parseInt(e.currentTarget.value, 10);
          if (n > 0) updateLogSettings({ maxEntries: n });
        }}
      /> entries</label
    >
  </fieldset>
  <div class="flex justify-end">
    <button type="button" class="rounded-md bg-accent-600 px-4 py-1.5 text-sm text-white" onclick={() => (panels.settings = false)}>Done</button>
  </div>
</Modal>
