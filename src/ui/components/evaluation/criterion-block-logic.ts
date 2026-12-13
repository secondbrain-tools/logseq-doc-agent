import { ICONS } from "../../icons";
import type { Issue } from "../../../domain/evaluation/entity";

/**
 * Extra class for the confidence badge when the AI confidence score is low.
 */
export function confidenceBadgeClass(confidence: number | undefined): string {
  return confidence !== undefined && confidence < 60 ? "lda-confidence-low" : "";
}

/**
 * Whether an issue carries legacy "done" user feedback, which the compact
 * issue list marks as resolved. Purely feedback-based; issue.status is
 * deliberately not consulted here.
 */
export function hasDoneFeedback(issue: Issue): boolean {
  return issue.user_feedback?.some((fb) => fb.type === "done") || false;
}

/**
 * Impact level worth flagging with a badge in the compact issue list;
 * "low" (the default) is not flagged.
 */
export function flaggedImpact(issue: Issue): "high" | "medium" | undefined {
  return issue.impact && issue.impact !== "low" ? issue.impact : undefined;
}

/** Human-readable label for a flagged impact level. */
export function impactTitle(impact: "high" | "medium"): string {
  return impact === "high" ? "High Impact" : "Medium Impact";
}

/** Single-letter badge text for a flagged impact level. */
export function impactBadgeLetter(impact: "high" | "medium"): string {
  return impact === "high" ? "H" : "M";
}

/** Chevron icon for the criterion header, by expansion state. */
export function chevronIcon(expanded: boolean): string {
  return expanded ? ICONS.chevronDown : ICONS.chevronRight;
}
