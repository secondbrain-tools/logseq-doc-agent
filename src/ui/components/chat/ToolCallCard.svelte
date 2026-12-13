<script lang="ts">
  import type { MessagePart } from "../../../domain/chat/types";
  import { getToolSummary } from "./message-bubble.utils";
  import { clickHandler } from "../../util/actions";

  interface Props {
    part: MessagePart;
    pIndex: number;
    resultPart: MessagePart | undefined;
    isCollapsed: boolean;
    onToggleCollapse: (partIndex: number) => void;
  }
  let { part, pIndex, resultPart, isCollapsed, onToggleCollapse }: Props = $props();

  const summary = $derived(getToolSummary(part, resultPart));
  const resultText = $derived(
    typeof resultPart?.toolResult === "string"
      ? resultPart.toolResult
      : resultPart
        ? JSON.stringify(resultPart.toolResult, null, 2)
        : "",
  );
</script>

<div
  class="mb-2 border rounded text-xs lda-tool-call"
  style="background: var(--ls-secondary-background-color); border-color: var(--ls-border-color); width: 100%; max-width: min(16rem, 100%);"
>
  <!-- Header -->
  <button
    type="button"
    class="flex justify-between items-center w-full p-2 cursor-pointer focus:outline-none hover:opacity-80 transition-opacity gap-3"
    style="background: none; border: none; color: var(--ls-primary-text-color); text-align: left;"
    use:clickHandler={() => onToggleCollapse(pIndex)}
    aria-expanded={!isCollapsed}
  >
    <div class="flex items-center gap-2 font-mono overflow-hidden">
      <span>🔨</span>
      <div class="flex items-baseline gap-2 overflow-hidden">
        <span class="font-bold whitespace-nowrap">{part.toolName}</span>
        {#if summary}
          <span class="opacity-60 truncate font-normal text-[10px]">{summary}</span>
        {/if}
      </div>
      {#if resultPart}
        <span
          class="text-green-500 flex-shrink-0"
          style="color: var(--ls-success-text-color, green);">✔</span
        >
      {/if}
    </div>
    <div class="font-bold text-lg leading-none ml-auto pl-2">
      {isCollapsed ? "+" : "−"}
    </div>
  </button>

  <!-- Expanded Content -->
  {#if !isCollapsed}
    <div class="p-2 border-t lda-animate-fadeIn" style="border-color: var(--ls-border-color);">
      {#if part.toolArgs}
        <div class="mb-2">
          <div class="font-semibold mb-1 opacity-70">Parameters:</div>
          <pre
            class="overflow-x-auto p-2 rounded border custom-scrollbar"
            style="background: var(--ls-primary-background-color); border-color: var(--ls-border-color); color: var(--ls-primary-text-color); max-height: 200px;">{JSON.stringify(
              part.toolArgs,
              null,
              2,
            )}</pre>
        </div>
      {/if}
      {#if resultPart}
        <div class="mt-2">
          <div class="font-semibold mb-1 opacity-70">Result:</div>
          <pre
            class="overflow-x-auto p-2 rounded border custom-scrollbar"
            style="background: var(--ls-tertiary-background-color, #f5f5f5); border-color: var(--ls-border-color); color: var(--ls-primary-text-color); max-height: 200px;">{resultText}</pre>
        </div>
      {:else}
        <div class="italic opacity-50 mt-1">Waiting for result...</div>
      {/if}
    </div>
  {/if}
</div>
