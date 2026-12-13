<script lang="ts">
  import type { Message } from "../../../domain/chat/types";
  import type { ResponseSection as ResponseSectionData } from "../../util/message-bubble.sections";
  import ResponseSection from "./ResponseSection.svelte";
  import ChatModal from "./ChatModal.svelte";
  import { ICONS } from "../../icons";
  import { clickHandler } from "../../util/actions";

  interface Props {
    msg: Message;
    onContextMenu: (e: MouseEvent, msg: Message) => void;
    closeExpanded: () => void;
    expandedSections: ResponseSectionData[];
    collapsedSections: Record<string, boolean>;
    toggleSection: (key: string) => void;
    contentEl: HTMLElement | null;
  }
  let {
    msg,
    onContextMenu,
    closeExpanded,
    expandedSections,
    collapsedSections,
    toggleSection,
    contentEl = $bindable(null),
  }: Props = $props();
</script>

<ChatModal isOpen={true} onClose={closeExpanded} title="Response">
  {#snippet headerActions()}
    <button
      type="button"
      class="lda-btn-icon-sm lda-response-restore"
      title="Restore inline"
      aria-label="Restore inline"
      use:clickHandler={closeExpanded}
    >
      {@html ICONS.restore}
    </button>
  {/snippet}
  <div
    class="lda-response-shell lda-response-shell--expanded"
    bind:this={contentEl}
    role="region"
    aria-label="Response content"
    oncontextmenu={(e) => onContextMenu(e, msg)}
  >
    <div class="lda-response-content">
      {#each expandedSections as section}
        <ResponseSection {section} {collapsedSections} onToggle={toggleSection} />
      {/each}
    </div>
  </div>
</ChatModal>
