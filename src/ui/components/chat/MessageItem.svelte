<script lang="ts">
  import type { Message } from "../../../domain/chat/types";
  import { findToolResult, type DisplayItem } from "./message-bubble.utils";
  import MessageBubbleResponse from "./MessageBubbleResponse.svelte";
  import ToolCallCard from "./ToolCallCard.svelte";
  import ReasoningBlock from "./ReasoningBlock.svelte";
  import ContextBlock from "./ContextBlock.svelte";
  import PromptTag from "./PromptTag.svelte";
  import ToolGroupList from "./ToolGroupList.svelte";
  import ToolGroupCard from "./ToolGroupCard.svelte";

  interface Props {
    msg: Message;
    item: DisplayItem;
    groupStates: Record<string, boolean>;
    toggleGroup: (key: string | number) => void;
    collapsedSections: Record<string, boolean>;
    toggleSection: (key: string) => void;
    onToggleCollapse: (partIndex: number) => void;
  }
  let {
    msg,
    item,
    groupStates,
    toggleGroup,
    collapsedSections,
    toggleSection,
    onToggleCollapse,
  }: Props = $props();
</script>

{#if item.type === "part"}
  <!-- Render Single Part -->
  {@const part = item.part}
  {@const pIndex = item.index}

  {#if part.type === "reasoning"}
    <ReasoningBlock {part} pIndex={pIndex} {onToggleCollapse} />
  {:else if part.type === "tool_call"}
    {@const resultPart = findToolResult(msg, part.toolCallId)}
    {@const isCollapsed = part.isCollapsed ?? true}
    <ToolCallCard {part} pIndex={pIndex} {resultPart} {isCollapsed} {onToggleCollapse} />
  {:else if part.type === "content"}
    <MessageBubbleResponse
      text={part.text || ""}
      {collapsedSections}
      onToggleSection={toggleSection}
    />
  {:else if part.type === "context"}
    <ContextBlock {part} />
  {:else if part.type === "prompt"}
    <PromptTag {part} />
  {/if}
{:else if item.type === "tool_group"}
  {@const groupKey = item.subgroups[0].parts[0].index}
  {@const isMulti = item.subgroups.length > 1}

  {#if isMulti}
    <ToolGroupList
      label={item.label}
      {groupKey}
      subgroups={item.subgroups}
      {groupStates}
      {toggleGroup}
      {onToggleCollapse}
    />
  {:else}
    <ToolGroupCard
      subgroup={item.subgroups[0]}
      isExpanded={groupStates[String(groupKey)] ?? false}
      onToggle={() => toggleGroup(groupKey)}
      {onToggleCollapse}
    />
  {/if}
{/if}
