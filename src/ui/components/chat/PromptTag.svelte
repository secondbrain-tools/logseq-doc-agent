<script lang="ts">
  import type { MessagePart } from "../../../domain/chat/types";

  interface Props {
    part: MessagePart;
  }
  let { part }: Props = $props();
</script>

<span class="lda-prompt-bubble-tag">
  <span class="lda-prompt-bubble-icon">✨</span>
  <span class="lda-prompt-bubble-name">{part.promptName}</span>
</span>
