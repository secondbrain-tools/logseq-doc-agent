<script lang="ts">
  import type { ToolSubGroup } from "./message-bubble.utils";
  import ToolGroupCard from "./ToolGroupCard.svelte";
  import { clickHandler } from "../../util/actions";

  interface Props {
    label: string;
    groupKey: string | number;
    subgroups: ToolSubGroup[];
    groupStates: Record<string, boolean>;
    toggleGroup: (key: string | number) => void;
    onToggleCollapse: (partIndex: number) => void;
  }
  let { label, groupKey, subgroups, groupStates, toggleGroup, onToggleCollapse }: Props =
    $props();

  function isGroupExpanded(key: string | number) {
    return groupStates[String(key)] ?? false;
  }
</script>

<div class="mb-2 pl-2">
  <button
    class="text-xs font-medium flex items-center hover:underline focus:outline-none"
    style="color: var(--ls-secondary-text-color); background: none; border: none; cursor: pointer;"
    use:clickHandler={() => toggleGroup(groupKey)}
  >
    <span class="mr-1">{isGroupExpanded(groupKey) ? "▼" : "▶"}</span>
    {label}
  </button>
  {#if isGroupExpanded(groupKey)}
    <div class="pl-2 mt-2 flex flex-col gap-2 lda-animate-fadeIn">
      {#each subgroups as subgroup, subIndex}
        <ToolGroupCard
          {subgroup}
          isExpanded={isGroupExpanded(`${groupKey}_${subIndex}`)}
          onToggle={() => toggleGroup(`${groupKey}_${subIndex}`)}
          {onToggleCollapse}
        />
      {/each}
    </div>
  {/if}
</div>
