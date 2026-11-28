<script lang="ts">
  // The typed password goes straight to the waiting op and the field is
  // cleared; it is never put in app state (SPEC §6.3).
  import { answerPassword, passwordPrompt } from "../actions.svelte.ts";
  import Modal from "./Modal.svelte";

  let input: HTMLInputElement;
  const TEXT = {
    locked: ["This PDF is password-protected", "Enter its password to open it."],
    wrong: ["Wrong password", "Check caps lock and try again."],
    permission: ["The file's owner blocked editing", "Enter the owner password to remove the protection."],
  } as const;

  function submit(e: SubmitEvent) {
    e.preventDefault();
    const pw = input.value;
    input.value = "";
    answerPassword(pw);
  }
  function cancel() {
    input.value = "";
    answerPassword(null);
  }
  $effect(() => {
    if (passwordPrompt.open) queueMicrotask(() => input?.focus());
  });
</script>

<Modal open={passwordPrompt.open} title={TEXT[passwordPrompt.reason][0]} onclose={cancel}>
  <form onsubmit={submit} class="flex flex-col gap-3" autocomplete="off">
    <label class="text-sm"
      >{TEXT[passwordPrompt.reason][1]}
      <input bind:this={input} type="password" name="password" autocomplete="off" class="mt-1 w-full rounded-md border border-zinc-300 bg-white px-2 py-1.5 dark:border-zinc-700 dark:bg-zinc-950" />
    </label>
    <div class="flex justify-end gap-2">
      <button type="button" class="rounded-md px-3 py-1.5 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" onclick={cancel}>Cancel</button>
      <button type="submit" class="rounded-md bg-accent-600 px-4 py-1.5 text-sm text-white">Unlock</button>
    </div>
  </form>
</Modal>
