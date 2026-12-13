<script lang="ts">
  import type { Message } from "../../../domain/chat/types";
  import { buildDisplayItems } from "./message-bubble.utils";
  import MessageMeta from "./MessageMeta.svelte";
  import MessageItem from "./MessageItem.svelte";
  import FlatContent from "./FlatContent.svelte";
  import ExpandedResponseModal from "./ExpandedResponseModal.svelte";
  import { ICONS } from "../../icons";
  import { buildResponseSections } from "../../util/message-bubble.sections";
  import { clickAction } from "../../util/actions";
  import { tick } from "svelte";

  interface Props {
    msg: Message;
    onToggleCollapse: (partIndex: number) => void;
    onContextMenu: (e: MouseEvent, msg: Message) => void;
    onSelect?: () => void;
    isHighlighted?: boolean;
    maximizeSignal?: number;
  }
  let {
    msg,
    onToggleCollapse,
    onContextMenu,
    onSelect,
    isHighlighted = false,
    maximizeSignal = 0,
  }: Props = $props();

  let displayItems = $derived(buildDisplayItems(msg));

  // Local state for groups (keyed by index of first item or unique key)
  let groupStates = $state<Record<string, boolean>>({}); // key -> isExpanded

  function toggleGroup(key: string | number) {
    const k = String(key);
    groupStates[k] = !groupStates[k];
  }

  let isThinking = $derived(
    msg.role === "assistant" && (!msg.parts || msg.parts.length === 0) && !msg.content,
  );

  // ── Response maximize / section collapse ──
  let isExpanded = $state(false);
  let collapsedSections = $state<Record<string, boolean>>({});
  let inlineScrollContainer = $state<HTMLElement | null>(null);
  let savedScrollTop = 0;
  let modalContentEl = $state<HTMLElement | null>(null);

  // Combine all text from content parts for the expanded view
  let fullResponseText = $derived(
    msg.parts
      ? msg.parts
          .filter((p) => p.type === "content")
          .map((p) => p.text || "")
          .join("\n\n")
      : msg.content || "",
  );

  let expandedSections = $derived(buildResponseSections(fullResponseText));

  function toggleSection(key: string) {
    collapsedSections[key] = !collapsedSections[key];
  }

  function toggleExpanded() {
    if (!isExpanded && inlineScrollContainer) {
      savedScrollTop = inlineScrollContainer.scrollTop;
    }
    isExpanded = !isExpanded;

    if (!isExpanded && inlineScrollContainer) {
      tick().then(() => {
        inlineScrollContainer!.scrollTop = savedScrollTop;
      });
    }
  }

  function closeExpanded() {
    isExpanded = false;
    if (inlineScrollContainer) {
      tick().then(() => {
        inlineScrollContainer!.scrollTop = savedScrollTop;
      });
    }
  }

  // ── External maximize trigger (from parent via context menu / keyboard) ──
  let prevMaximizeSignal = 0;
  $effect(() => {
    if (maximizeSignal !== 0 && maximizeSignal !== prevMaximizeSignal) {
      prevMaximizeSignal = maximizeSignal;
      toggleExpanded();
    }
  });
</script>

<div class="lda-message-row {msg.role}">
  <!-- Avatar / Sender Name -->
  <MessageMeta {msg} />

  <!-- Bubble -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  {#if !isThinking}
    <div
      class="lda-bubble {msg.role === 'user' ? 'ls-bg-user' : 'ls-bg-agent'}"
      bind:this={inlineScrollContainer}
      oncontextmenu={(e) => onContextMenu(e, msg)}
      onclick={() => onSelect?.()}
      class:lda-bubble-highlighted={isHighlighted}
    >
      <!-- Maximize button (assistant bubbles with text) -->
      {#if msg.role === "assistant" && fullResponseText.trim()}
        <button
          type="button"
          class="lda-response-maximize"
          title="Maximize response"
          aria-label="Maximize response"
          use:clickAction={toggleExpanded}
        >
          {@html ICONS.maximizeInput}
        </button>
      {/if}

      <!-- Standard Content (Flat) -->
      <FlatContent {msg} {collapsedSections} {toggleSection} />

      <!-- Multi-part Content -->
      {#if msg.parts}
        {#each displayItems as item}
          <MessageItem
            {msg}
            {item}
            {groupStates}
            {toggleGroup}
            {collapsedSections}
            {toggleSection}
            {onToggleCollapse}
          />
        {/each}
      {/if}
    </div>
  {/if}
</div>

{#if isExpanded}
  <ExpandedResponseModal
    {msg}
    {onContextMenu}
    {closeExpanded}
    {expandedSections}
    {collapsedSections}
    {toggleSection}
    bind:contentEl={modalContentEl}
  />
{/if}
