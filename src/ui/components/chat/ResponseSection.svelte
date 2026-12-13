<script lang="ts">
  import ResponseSection from "./ResponseSection.svelte";
  import type { ResponseSection as ResponseSectionData } from "../../util/message-bubble.sections";
  import { clickHandler } from "../../util/actions";
  import { ICONS } from "../../icons";
  import { sectionClass, toggleLabel } from "./response-section-logic";

  interface Props {
    section: ResponseSectionData;
    collapsedSections: Record<string, boolean>;
    onToggle: (key: string) => void;
  }

  let { section, collapsedSections, onToggle }: Props = $props();

  let isCollapsed = $derived(collapsedSections[section.key] ?? false);
  let label = $derived(toggleLabel(isCollapsed, section.headingText));
</script>

{#snippet headerButton()}
  <button
    type="button"
    class="lda-response-section-header lda-response-section-header--button"
    aria-expanded={!isCollapsed}
    aria-label={label}
    title={label}
    use:clickHandler={() => onToggle(section.key)}
  >
    <span
      class="lda-response-section-toggle {isCollapsed
        ? 'lda-response-section-toggle--collapsed'
        : ''}"
      aria-hidden="true"
    >
      {@html ICONS.chevronDown}
    </span>
    <span class="lda-response-section-heading">{@html section.headingHtml}</span>
  </button>
{/snippet}

{#snippet headerStatic()}
  <div class="lda-response-section-header">
    <span class="lda-response-section-heading">{@html section.headingHtml}</span>
  </div>
{/snippet}

{#snippet body()}
  <div class="lda-response-section-body">
    {#if section.bodyHtml}
      <div class="markdown-body">{@html section.bodyHtml}</div>
    {/if}

    {#each section.children as child}
      <ResponseSection section={child} {collapsedSections} {onToggle} />
    {/each}
  </div>
{/snippet}

<section class={sectionClass(section)} data-response-section={section.key}>
  {#if section.level > 0}
    {#if section.isCollapsible}
      {@render headerButton()}
    {:else}
      {@render headerStatic()}
    {/if}
  {/if}

  {#if !isCollapsed}
    {@render body()}
  {/if}
</section>
