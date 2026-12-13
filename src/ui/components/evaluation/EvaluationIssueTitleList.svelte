<script lang="ts">
import { ICONS } from "../../icons";
import type { Issue } from "../../../domain/evaluation/entity";
import { genericClick } from "./evaluation-review-logic";
import { flaggedImpact, hasDoneFeedback, impactBadgeLetter, impactTitle } from "./criterion-block-logic";

let {
  issues,
  onIssueClick,
}: {
  issues: Issue[];
  onIssueClick: (issue: Issue, issueIdx: number) => void;
} = $props();
</script>

<!-- Compact mode: clickable issue titles only -->
<div class="lda-issue-title-list">
  {#each issues as issue, issueIdx}
    {@const isDone = hasDoneFeedback(issue)}
    {@const impact = flaggedImpact(issue)}
    <button
      type="button"
      class="lda-issue-title-btn {isDone ? 'lda-issue-title-done' : ''}"
      use:genericClick={() => onIssueClick(issue, issueIdx)}
    >
      <span class="lda-issue-title-text">{issue.description}</span>
      <div class="lda-issue-title-meta">
        {#if isDone}
          <span class="lda-issue-done-badge">✓</span>
        {:else if impact}
          <span
            class="lda-impact-tag lda-impact-{impact}"
            title={impactTitle(impact)}
            aria-label={impactTitle(impact)}
            >{impactBadgeLetter(impact)}</span
          >
        {/if}
        {@html ICONS.chevronRight}
      </div>
    </button>
  {/each}
</div>
