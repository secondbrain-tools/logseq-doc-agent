<script lang="ts">
  import { slide } from "svelte/transition";
  import type { MessagePart } from "../../../domain/chat/types";
  import { clickHandler } from "../../util/actions";

  interface Props {
    part: MessagePart;
    pIndex: number;
    onToggleCollapse: (partIndex: number) => void;
  }
  let { part, pIndex, onToggleCollapse }: Props = $props();
</script>

<div class="mb-2 pl-2" style="border-color: var(--ls-border-color);">
  <button
    class="text-xs font-medium flex items-center hover:underline focus:outline-none"
    style="color: var(--ls-secondary-text-color); background: none; border: none; cursor: pointer;"
    use:clickHandler={() => onToggleCollapse(pIndex)}
  >
    <span class="mr-1">{part.isCollapsed ? "▶" : "▼"}</span>
    Reasoning
  </button>
  {#if !part.isCollapsed}
    <div
      transition:slide={{
        duration: 300,
        axis: "y",
      }}
      class="text-xs italic mt-1 lda-animate-fadeIn"
      style="color: var(--ls-secondary-text-color);"
    >
      {part.text}
    </div>
  {/if}
</div>
