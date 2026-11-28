<script lang="ts">
  import type { Snippet } from "svelte";

  let { open, title, onclose, dismissable = true, children }: { open: boolean; title: string; onclose?: () => void; dismissable?: boolean; children: Snippet } = $props();
  let dialog: HTMLDialogElement;

  $effect(() => {
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  });
</script>

<dialog
  bind:this={dialog}
  aria-label={title}
  class="m-auto w-[min(42rem,calc(100vw-2rem))] rounded-card bg-white p-0 text-zinc-900 shadow-xl backdrop:bg-black/50 dark:bg-zinc-900 dark:text-zinc-100"
  oncancel={(e) => {
    e.preventDefault();
    if (dismissable) onclose?.();
  }}
>
  <div class="flex flex-col gap-3 p-5">
    <h2 class="text-lg font-semibold">{title}</h2>
    {@render children()}
  </div>
</dialog>
