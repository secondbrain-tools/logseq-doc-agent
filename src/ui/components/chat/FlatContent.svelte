<script lang="ts">
  import type { Message } from "../../../domain/chat/types";
  import MessageBubbleResponse from "./MessageBubbleResponse.svelte";
  import { renderMarkdownHtml } from "../../util/message-bubble.sections";

  interface Props {
    msg: Message;
    collapsedSections: Record<string, boolean>;
    toggleSection: (key: string) => void;
  }
  let { msg, collapsedSections, toggleSection }: Props = $props();
</script>

{#if !msg.parts || msg.parts.length === 0}
  {#if msg.role === "assistant"}
    <MessageBubbleResponse
      text={msg.content}
      {collapsedSections}
      onToggleSection={toggleSection}
    />
  {:else}
    <div class="markdown-body">{@html renderMarkdownHtml(msg.content)}</div>
  {/if}
{/if}
