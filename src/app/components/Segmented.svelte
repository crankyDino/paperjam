<script lang="ts" generics="T extends string">
  // A row of mutually exclusive choices: real radio inputs, so it works with
  // the keyboard and screen readers, styled as one segmented control.
  let { name, label, options, value = $bindable() }: { name: string; label: string; options: { value: T; label: string }[]; value: T } = $props();
</script>

<div role="radiogroup" aria-label={label} class="flex gap-1 rounded-lg border border-zinc-200 bg-zinc-50 p-1 dark:border-zinc-800 dark:bg-zinc-950">
  {#each options as o (o.value)}
    <label
      class="flex-1 cursor-pointer rounded-md px-3 py-1.5 text-center text-sm text-zinc-500 transition-colors select-none hover:text-zinc-900 has-checked:bg-white has-checked:text-zinc-900 has-checked:shadow-sm has-focus-visible:ring-2 has-focus-visible:ring-accent-500 dark:hover:text-zinc-100 dark:has-checked:bg-zinc-800 dark:has-checked:text-white"
    >
      <input class="sr-only" type="radio" {name} value={o.value} bind:group={value} />{o.label}
    </label>
  {/each}
</div>
