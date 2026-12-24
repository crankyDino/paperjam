<script lang="ts">
  // SPEC §8.3: errors are assertive, warnings/info/success are polite.
  // Each kind auto-dismisses on its own timer (success 15 s, info 5 s, warn
  // 45 s, error 80 s); the ✕ button dismisses any of them early. Every toast
  // has an icon and text.
  import type { ErrorAction } from "../../contracts.ts";
  import { handleAction } from "../actions.svelte.ts";
  import { dismiss, toasts, type Toast } from "../state/toasts.svelte.ts";

  const ACTION_LABELS: Record<ErrorAction, string> = {
    retry: "Retry",
    "enter-password": "Enter password",
    "open-logs": "Open logs",
    reload: "Reload",
    "open-report": "Open report",
    "show-matches": "Show matches",
  };
  const ICONS = { error: "✗", warn: "!", info: "i", success: "✓" } as const;
  const STYLES = {
    error: "border-red-300 bg-red-50 text-red-950 dark:border-red-800 dark:bg-red-950 dark:text-red-100",
    warn: "border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100",
    info: "border-zinc-300 bg-white text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100",
    success: "border-green-300 bg-green-50 text-green-950 dark:border-green-800 dark:bg-green-950 dark:text-green-100",
  } as const;

  let open = $state<Record<number, boolean>>({});
  const errors = $derived(toasts.filter((t) => t.kind === "error"));
  const others = $derived(toasts.filter((t) => t.kind !== "error"));

  async function copyDetails(t: Toast) {
    open[t.id] = !open[t.id];
    try {
      await navigator.clipboard?.writeText(`paperjam ${__APP_VERSION__} ${t.details ?? ""}`);
    } catch {
      // Clipboard may be unavailable (file://); the line is shown instead.
    }
  }
</script>

{#snippet toast(t: Toast)}
  <div class={["pointer-events-auto rounded-card border p-3 shadow-lg", STYLES[t.kind]]} data-toast={t.kind}>
    <div class="flex gap-2">
      <span aria-hidden="true" class="font-bold">{ICONS[t.kind]}</span>
      <div class="min-w-0 flex-1">
        <p class="font-medium">{t.title}</p>
        {#if t.hint}<p class="text-sm opacity-90">{t.hint}</p>{/if}
        {#if open[t.id] && t.details}<p class="mt-1 font-mono text-xs opacity-80">{t.details}</p>{/if}
        <div class="mt-2 flex flex-wrap gap-2">
          {#each t.actions as a (a)}
            <button type="button" class="rounded border border-current px-2 py-0.5 text-sm" onclick={() => (handleAction(a), dismiss(t.id))}>{ACTION_LABELS[a]}</button>
          {/each}
          {#if t.details}
            <button type="button" class="rounded px-2 py-0.5 text-sm underline" onclick={() => copyDetails(t)}>Details</button>
          {/if}
        </div>
      </div>
      <button type="button" class="self-start rounded px-1" aria-label="Dismiss" onclick={() => dismiss(t.id)}>✕</button>
    </div>
  </div>
{/snippet}

<div class="pointer-events-none fixed right-4 bottom-4 z-50 flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-2">
  <div role="alert" aria-live="assertive" class="flex flex-col gap-2">
    {#each errors as t (t.id)}{@render toast(t)}{/each}
  </div>
  <div role="status" aria-live="polite" class="flex flex-col gap-2">
    {#each others as t (t.id)}{@render toast(t)}{/each}
  </div>
</div>
