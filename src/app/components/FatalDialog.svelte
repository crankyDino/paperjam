<script lang="ts">
  // Fatal errors (e.g. E_WASM_INIT) block the app instead of toasting (SPEC §8.3).
  import { fatal } from "../state/toasts.svelte.ts";
  import Modal from "./Modal.svelte";
</script>

<Modal open={!!fatal.error} title={fatal.error?.title ?? ""} dismissable={false}>
  <p class="flex gap-2"><span aria-hidden="true" class="font-bold text-red-700">✗</span>{fatal.error?.hint}</p>
  <p class="text-sm text-zinc-600 dark:text-zinc-400">Your files are safe on your device. Nothing was uploaded.</p>
  <p class="font-mono text-xs text-zinc-500">code={fatal.error?.code}</p>
  <div class="flex justify-end">
    <button type="button" class="rounded-md bg-accent-600 px-4 py-1.5 text-sm text-white" onclick={() => location.reload()}>Reload</button>
  </div>
</Modal>
