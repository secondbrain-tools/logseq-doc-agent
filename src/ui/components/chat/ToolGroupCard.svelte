<script lang="ts">
  import type { ToolSubGroup } from "./message-bubble.utils";
  import { clickHandler } from "../../util/actions";
  import ToolCallCard from "./ToolCallCard.svelte";

  interface Props {
    subgroup: ToolSubGroup;
    isExpanded: boolean;
    onToggle: () => void;
    onToggleCollapse: (partIndex: number) => void;
  }
  let { subgroup, isExpanded, onToggle, onToggleCollapse }: Props = $props();
</script>

<div class="mb-2 relative" style="width: fit-content; max-width: min(16rem, 100%);">
  <!-- Stack effect layers -->
  {#if !isExpanded}
    <div
      class="absolute top-1 left-1 w-full h-full rounded border"
      style="background: var(--ls-secondary-background-color); border-color: var(--ls-border-color); opacity: 0.5; z-index: 0;"
    ></div>
  {/if}

  <button
    class="flex items-center gap-2 p-2 rounded border text-xs cursor-pointer hover:bg-opacity-80 transition hover:shadow-sm relative z-10"
    style="background: var(--ls-secondary-background-color); border-color: var(--ls-border-color); color: var(--ls-primary-text-color); width: 100%; min-width: 0;"
    use:clickHandler={onToggle}
  >
    <span class="font-mono">🔨</span>
    <span class="font-bold flex-1 text-left">{subgroup.label}</span>
    <span
      class="text-[10px] transform transition-transform {isExpanded
        ? 'rotate-180'
        : ''}">▼</span
    >
  </button>

  {#if isExpanded}
    <div
      class="pl-4 mt-2 border-l-2 flex flex-col gap-2 lda-animate-fadeIn"
      style="border-color: var(--ls-border-color);"
    >
      {#each subgroup.parts as p}
        {@const part = p.part}
        {@const isCollapsed = part.isCollapsed ?? true}
        <ToolCallCard {part} pIndex={p.index} resultPart={p.result} {isCollapsed} {onToggleCollapse} />
      {/each}
    </div>
  {/if}
</div>
