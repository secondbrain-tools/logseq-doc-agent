<script lang="ts">
  import type { Message } from "../../../domain/chat/types";

  interface Props {
    msg: Message;
  }
  let { msg }: Props = $props();
</script>

<div class="lda-message-meta">
  <div
    class="lda-avatar {msg.role === 'user' ? 'ls-accent-user' : 'ls-accent-agent'}"
    style="background-color: {msg.role === 'user'
      ? 'var(--ls-link-text-color)'
      : 'var(--ls-secondary-text-color)'};"
  ></div>
  <span class="font-bold">{msg.personalityName || (msg.role === "user" ? "You" : "AI")}</span>
</div>
