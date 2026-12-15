<script lang="ts">
  import { comboFromEvent } from '@/lib/hotkey';

  let { value = $bindable('') }: { value: string } = $props();
  let recording = $state(false);

  function onkeydown(e: KeyboardEvent) {
    if (!recording) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
      recording = false;
      return;
    }
    if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.altKey && !e.metaKey) {
      value = '';
      recording = false;
      return;
    }
    const combo = comboFromEvent(e);
    if (!combo) return; // waiting for a non-modifier key
    value = combo;
    recording = false;
  }
</script>

<button
  type="button"
  class="hotkey"
  class:recording
  onclick={() => (recording = !recording)}
  {onkeydown}
  onblur={() => (recording = false)}
  title="Click, then press a key combination. Esc cancels, Backspace clears."
>
  {#if recording}
    Press keys…
  {:else if value}
    {#each value.split('+') as key, i}
      {#if i > 0}<span class="plus">+</span>{/if}<kbd>{key}</kbd>
    {/each}
  {:else}
    <span class="muted">Set hotkey</span>
  {/if}
</button>

<style>
  .hotkey {
    min-width: 150px;
    justify-content: flex-start;
  }
  .recording {
    border-color: var(--accent);
    color: var(--accent);
  }
  .plus {
    margin: 0 2px;
    color: var(--muted);
  }
</style>
