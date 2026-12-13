import type {
  BlockEvaluation,
  CriterionResult,
  Issue,
  UserFeedback,
} from "../../../domain/evaluation/entity";
import type { ContextScope } from "../../../domain/evaluation/issue-reply.types";
import { Services } from "../../../services";
import {
  LDA_MERGE_PROPERTY,
  extractExistingMergeData,
  splitContentAttributes,
} from "../../../domain/logseq/properties";
import type { MergeEntity } from "../../../domain/merge/entity";
import { resolveSourceIdToUuid } from "../../../application/services/block-resolver";

export function groupByCategory(results: CriterionResult[]): Record<string, CriterionResult[]> {
  const groups: Record<string, CriterionResult[]> = {};
  for (const res of results) {
    const cat = res.category || "Uncategorized";
    if (!groups[cat]) groups[cat] = [];
    groups[cat].push(res);
  }
  return groups;
}

export function getSeverity(score: number): "excellent" | "good" | "warning" | "bad" | "muted" {
  if (score === 0) return "muted";
  if (score > 4) return "excellent";
  if (score > 3) return "good";
  if (score > 2) return "warning";
  return "bad";
}
type FeedbackType = "reply" | "change_proposal" | "done" | "self_suggestion";

function createFeedback(type: FeedbackType, text: string) {
  return {
    type,
    text: text.trim(),
    created_at: new Date().toISOString(),
  };
}

/**
 * Optimistically appends a feedback entry to the in-memory evaluation copy
 * (the matching criterion/issue), returning the updated clone.
 */
function appendFeedbackToEvaluation(
  evaluationData: BlockEvaluation,
  criterionId: string,
  issueIdx: number,
  feedback: { type: string; text: string; created_at: string },
): BlockEvaluation {
  const cloned = JSON.parse(JSON.stringify(evaluationData));
  for (const res of cloned.results) {
    if (res.criterion_id === criterionId && res.issues?.[issueIdx]) {
      const issue = res.issues[issueIdx] as Issue; // Cast to bypass strict type error if any
      if (!issue.user_feedback) issue.user_feedback = [];
      issue.user_feedback.push(feedback as any); // To be safe with generated type from Zod
      break;
    }
  }
  return cloned;
}

export async function saveFeedback(
  blockId: string | undefined,
  criterionId: string,
  issueIdx: number,
  type: "reply" | "change_proposal",
  text: string,
  evaluationData: BlockEvaluation,
): Promise<BlockEvaluation> {
  if (!text.trim()) return evaluationData;

  const newFeedback = createFeedback(type, text);

  if (blockId) {
    Services.instance.evaluationReviewService
      .addFeedback(blockId, criterionId, newFeedback, issueIdx)
      .catch((err) => console.error("Failed to save feedback:", err));
  }

  // Optimistically update
  return appendFeedbackToEvaluation(evaluationData, criterionId, issueIdx, newFeedback);
}

export async function deleteFeedback(
  blockId: string | undefined,
  criterionId: string,
  issueIdx: number,
  feedbackIdx: number,
  evaluationData: BlockEvaluation,
): Promise<BlockEvaluation> {
  if (!blockId) return Promise.resolve(evaluationData);

  return Services.instance.evaluationReviewService
    .deleteFeedback(blockId, criterionId, feedbackIdx, issueIdx)
    .then(() => {
      const copy = JSON.parse(JSON.stringify(evaluationData));
      const c = copy.results.find((r: any) => r.criterion_id === criterionId);
      if (c && c.issues && c.issues[issueIdx] && c.issues[issueIdx].user_feedback) {
        c.issues[issueIdx].user_feedback.splice(feedbackIdx, 1);
      }
      return copy;
    });
}

export function editFeedback(
  blockId: string | undefined,
  criterionId: string,
  issueIdx: number,
  feedbackIdx: number,
  newText: string,
  evaluationData: BlockEvaluation,
): Promise<BlockEvaluation> {
  if (!blockId) return Promise.resolve(evaluationData);

  return Services.instance.evaluationReviewService
    .mutateEvaluation(blockId, (ev) => {
      const c = ev.results.find((r) => r.criterion_id === criterionId);
      if (c && c.issues && c.issues[issueIdx] && c.issues[issueIdx].user_feedback) {
        c.issues[issueIdx].user_feedback[feedbackIdx].text = newText;
      }
    })
    .then(() => {
      const copy = JSON.parse(JSON.stringify(evaluationData));
      const c = copy.results.find((r: any) => r.criterion_id === criterionId);
      if (c && c.issues && c.issues[issueIdx] && c.issues[issueIdx].user_feedback) {
        c.issues[issueIdx].user_feedback[feedbackIdx].text = newText;
      }
      return copy;
    });
}

export function startAiIssueReply(
  blockId: string | undefined,
  criterionId: string,
  issueIdx: number,
  evaluationData: BlockEvaluation,
  contextScope: ContextScope,
): Promise<BlockEvaluation> {
  if (!blockId) return Promise.resolve(evaluationData);
  return Services.instance.issueReplyService.replyToIssue(
    blockId,
    criterionId,
    issueIdx,
    evaluationData,
    contextScope,
  );
}

export async function toggleIssueDone(
  blockId: string | undefined,
  criterionId: string,
  issueIdx: number,
  isAlreadyDone: boolean,
  doneFeedbackIdx: number,
  evaluationData: BlockEvaluation,
): Promise<BlockEvaluation> {
  if (isAlreadyDone) {
    // Remove done feedback
    return deleteFeedback(blockId, criterionId, issueIdx, doneFeedbackIdx, evaluationData);
  } else {
    // Add done feedback
    const newFeedback = createFeedback("done", "Issue marked as done");

    if (blockId) {
      Services.instance.evaluationReviewService
        .addFeedback(blockId, criterionId, newFeedback, issueIdx)
        .catch((err) => console.error("Failed to mark issue done:", err));
    }

    return appendFeedbackToEvaluation(evaluationData, criterionId, issueIdx, newFeedback);
  }
}

export async function setIssueStatus(
  blockId: string | undefined,
  criterionId: string,
  issueIdx: number,
  status: "open" | "resolved" | "ignored",
  evaluationData: BlockEvaluation,
): Promise<BlockEvaluation> {
  const cloned = JSON.parse(JSON.stringify(evaluationData));
  for (const res of cloned.results) {
    if (res.criterion_id === criterionId && res.issues?.[issueIdx]) {
      const issue = res.issues[issueIdx] as Issue;
      issue.status = status;

      // Persist the status change
      if (blockId) {
        // We use the mutateEvaluation helper in EvaluationReviewService indirectly
        // by replacing the whole evaluation object for the block.
        // A dedicated method for updating issue properties could be added to the service,
        // but for now we can leverage the existing LogseqApi to write it back directly
        // since the service doesn't expose a generic mutate method.
        Services.instance.logseqApi
          .upsertBlockProperty(blockId, "logseq-doc-agent.evaluation", JSON.stringify(cloned))
          .catch((err: unknown) => console.error("Failed to persist issue status:", err));
      }
      break;
    }
  }
  return cloned;
}

export async function setSuggestionStatus(
  blockId: string | undefined,
  criterionId: string,
  issueIdx: number,
  suggestionIdx: number,
  status: "pending" | "accepted" | "dismissed",
  evaluationData: BlockEvaluation,
): Promise<BlockEvaluation> {
  const cloned = JSON.parse(JSON.stringify(evaluationData));
  for (const res of cloned.results) {
    if (
      res.criterion_id === criterionId &&
      res.issues?.[issueIdx] &&
      res.issues[issueIdx].suggestions?.[suggestionIdx]
    ) {
      const suggestion = res.issues[issueIdx].suggestions[suggestionIdx];
      suggestion.status = status;

      if (blockId) {
        Services.instance.logseqApi
          .upsertBlockProperty(blockId, "logseq-doc-agent.evaluation", JSON.stringify(cloned))
          .catch((err: unknown) => console.error("Failed to persist suggestion status:", err));
      }
      break;
    }
  }
  return cloned;
}

/**
 * Finds the UUID of the block (starting from `startUuid` and walking its children)
 * that contains `exactText` in its own body content.
 *
 * The LLM sometimes provides a parent block's source_id when the text actually
 * lives in one of its children, so we walk the subtree via the Logseq API.
 *
 * Returns the UUID of the matching block, or null if not found.
 */
type BlockInfo = { body: string; childUuids: string[] };
type LogseqBlockInfo = { content?: string; children?: { uuid?: string }[] };
type LogseqGlobal = {
  Editor?: {
    getBlock(uuid: string, opts: { includeChildren: boolean }): Promise<LogseqBlockInfo | null>;
  };
};

/** Fetches a block's body content and child UUIDs, or null when unavailable. */
async function fetchBlockInfo(uuid: string): Promise<BlockInfo | null> {
  // The logseq plugin API is injected on window; typed via LogseqGlobal above.
  const win = window as unknown as { logseq?: LogseqGlobal };
  const logseq = win.logseq;
  if (!logseq?.Editor) return null;

  try {
    const block = await logseq.Editor.getBlock(uuid, { includeChildren: true });
    if (!block) return null;

    const { body } = splitContentAttributes(block.content || "");
    const childUuids = (block.children ?? [])
      .map((child) => child.uuid)
      .filter((childUuid): childUuid is string => Boolean(childUuid));
    return { body, childUuids };
  } catch {
    // skip blocks that can't be fetched
    return null;
  }
}

async function findBlockContainingText(
  startUuid: string,
  exactText: string,
): Promise<string | null> {
  // BFS over the block subtree
  const queue: string[] = [startUuid];
  while (queue.length > 0) {
    const uuid = queue.shift()!;
    const info = await fetchBlockInfo(uuid);
    if (!info) continue;

    if (info.body.includes(exactText)) {
      return uuid;
    }
    queue.push(...info.childUuids);
  }

  return null;
}

/**
 * Step 1 of applySuggestion: locate the suggestion to apply within the
 * evaluation data, or null when the criterion/issue/suggestion path is invalid.
 */
export function locateSuggestion(
  evaluationData: BlockEvaluation,
  criterionId: string,
  issueIdx: number,
  suggestionIdx: number,
) {
  for (const res of evaluationData.results) {
    const suggestion =
      res.criterion_id === criterionId
        ? res.issues?.[issueIdx]?.suggestions?.[suggestionIdx]
        : undefined;
    if (suggestion) return suggestion;
  }
  return null;
}

/**
 * Step 2 of applySuggestion: resolve the child block UUID when a raw source_id
 * was provided, then find the block (or one of its children) containing the
 * target text.
 */
async function resolveTargetBlock(blockId: string, rawSourceId: string | null | undefined, exact: string) {
  const resolvedBlockId = (await resolveSourceIdToUuid(rawSourceId)) ?? blockId;
  console.log(
    `[applySuggestion] parentBlockId="${blockId}" rawSourceId="${rawSourceId}" => resolvedBlockId="${resolvedBlockId}"`,
  );
  return findBlockContainingText(resolvedBlockId, exact);
}

/**
 * Step 3 of applySuggestion: replace `exact` with `proposedText` in the
 * target block's body, persist the new content and merge metadata.
 * Returns false (with a warning) when the text vanished between lookup and apply.
 */
async function applyTextReplacement(
  targetBlockUuid: string,
  exact: string,
  proposedText: string,
): Promise<boolean> {
  const blockText = await Services.instance.logseqApi.Editor.getBlockText(targetBlockUuid);
  console.log(
    `[applySuggestion] blockText (${blockText.length} chars): "${blockText.substring(0, 120)}${blockText.length > 120 ? "..." : ""}"`,
  );

  const { body: currentBody, properties: existingPropsStr } = splitContentAttributes(blockText);

  if (!currentBody.includes(exact)) {
    // Should not happen since findBlockContainingText already verified inclusion
    console.warn(
      `[applySuggestion] Unexpected: text vanished from block "${targetBlockUuid}" between lookup and apply.`,
    );
    return false;
  }

  const newBody = currentBody.replace(exact, proposedText);
  const existingMergeData = extractExistingMergeData(blockText);
  const base = existingMergeData?.base || currentBody;

  const mergeData: MergeEntity = {
    type: "update",
    base: base,
  };

  const newContent = existingPropsStr ? existingPropsStr + "\n" + newBody : newBody;

  await Services.instance.logseqApi.Editor.updateBlock(targetBlockUuid, newContent);
  await Services.instance.logseqApi.upsertBlockProperty(
    targetBlockUuid,
    LDA_MERGE_PROPERTY,
    JSON.stringify(mergeData),
  );
  return true;
}

/**
 * Step 4 of applySuggestion: mark the suggestion accepted and the issue
 * resolved, then clear any highlight preview since the text just changed.
 */
async function markSuggestionApplied(
  blockId: string | undefined,
  criterionId: string,
  issueIdx: number,
  suggestionIdx: number,
  evaluationData: BlockEvaluation,
): Promise<BlockEvaluation> {
  let updatedData = await setSuggestionStatus(
    blockId,
    criterionId,
    issueIdx,
    suggestionIdx,
    "accepted",
    evaluationData,
  );
  updatedData = await setIssueStatus(blockId, criterionId, issueIdx, "resolved", updatedData);

  // Clear any highlight preview since text just changed
  Services.instance.evidenceHighlightService.clearPreview();

  return updatedData;
}

export async function applySuggestion(
  blockId: string | undefined,
  criterionId: string,
  issueIdx: number,
  suggestionIdx: number,
  evaluationData: BlockEvaluation,
  rawSourceId?: string | null,
): Promise<BlockEvaluation | null> {
  if (!blockId) return null;

  const targetSuggestion = locateSuggestion(evaluationData, criterionId, issueIdx, suggestionIdx);
  const exact = targetSuggestion?.selector?.exact;

  if (!targetSuggestion || !targetSuggestion.proposed_text || !exact) {
    console.error(
      "Suggestion cannot be applied automatically (missing proposed_text or selector.exact).",
      targetSuggestion,
    );
    return null;
  }

  try {
    const targetBlockUuid = await resolveTargetBlock(blockId, rawSourceId, exact);
    if (!targetBlockUuid) {
      console.warn(
        `[applySuggestion] Target text not found in block with source_id "${rawSourceId}" or any of its children. exact="${exact}"`,
      );
      return null;
    }
    console.log(`[applySuggestion] Target text found in block "${targetBlockUuid}"`);

    await applyTextReplacement(targetBlockUuid, exact, targetSuggestion.proposed_text);
    return await markSuggestionApplied(
      blockId,
      criterionId,
      issueIdx,
      suggestionIdx,
      evaluationData,
    );
  } catch (err) {
    console.error("Failed to apply suggestion:", err);
    return null;
  }
}

/**
 * Returns the raw source_id (e.g. "block:843") from the first evidence entry
 * of an issue, or null if none is present. Used to redirect highlight, preview,
 * and apply operations to the correct child block.
 */
export function getIssueSourceId(issue: Issue | undefined): string | null {
  return issue?.evidence?.[0]?.source_id ?? null;
}

export function getPreCommitmentSuggestion(
  issue: Issue | undefined,
  fallbackSuggestions: Record<string, string>,
  issueUniqueId: string,
): string | null {
  if (issue?.user_feedback) {
    const fb = issue.user_feedback.find((f: any) => f.type === "self_suggestion");
    if (fb) return fb.text;
  }
  return fallbackSuggestions[issueUniqueId] || null;
}

export function needsPreCommitment(
  issue: Issue | undefined,
  preCommitmentEnabled: boolean,
  fallbackSuggestions: Record<string, string>,
  issueUniqueId: string,
): boolean {
  if (!preCommitmentEnabled || !issue) return false;

  // Only if the issue has AI suggestions
  if (!issue.suggestions || issue.suggestions.length === 0) return false;

  return getPreCommitmentSuggestion(issue, fallbackSuggestions, issueUniqueId) === null;
}

export async function savePreCommitmentSuggestion(
  blockId: string | undefined,
  criterionId: string,
  issueIdx: number,
  text: string,
  evaluationData: BlockEvaluation,
): Promise<BlockEvaluation> {
  if (!text.trim()) return evaluationData;

  const feedback = createFeedback("self_suggestion", text);

  if (blockId) {
    Services.instance.evaluationReviewService
      .addFeedback(blockId, criterionId, feedback, issueIdx)
      .catch((err) => console.error("Failed to save self-suggestion:", err));
  }

  return appendFeedbackToEvaluation(evaluationData, criterionId, issueIdx, feedback);
}

/**
 * Whether an issue counts as done: explicitly resolved, or carrying legacy
 * "done" feedback.
 */
export function isIssueDone(issue: Issue | undefined): boolean {
  return issue?.status === "resolved" || issue?.user_feedback?.some((fb) => fb.type === "done") || false;
}

/** Index of the legacy "done" feedback entry, or -1 when absent. */
export function findDoneFeedbackIdx(issue: Issue | undefined): number {
  return issue?.user_feedback?.findIndex((fb) => fb.type === "done") ?? -1;
}

/** Whether the issue carries a change proposal from the user. */
export function hasChangeProposal(issue: Issue | undefined): boolean {
  return issue?.user_feedback?.some((fb) => fb.type === "change_proposal") ?? false;
}

/**
 * Decides what pressing the done/resolved toggle should do for an issue.
 * Pure decision logic; callers perform the resulting status/feedback updates.
 */
export function planDoneToggle(
  issue: Issue,
  isDone: boolean,
  doneFeedbackIdx: number,
): "reopen" | "reopenAndClean" | "resolve" {
  if (issue.status === "resolved" || issue.status === "ignored" || isDone) {
    return isDone && doneFeedbackIdx >= 0 ? "reopenAndClean" : "reopen";
  }
  return "resolve";
}

/**
 * Next active suggestion preview index: clicking the currently active
 * suggestion deselects it, clicking another one selects it.
 */
export function nextSuggestionPreview(
  activeIdx: number | null,
  clickedIdx: number,
): number | null {
  return activeIdx === clickedIdx ? null : clickedIdx;
}

/** Human label for a feedback type as shown in the feedback header. */
export function feedbackTypeLabel(type: string): string {
  return type === "ai_reply" ? "🤖 AI Reply" : type.replace("_", " ");
}

/** Placeholder text for the feedback input of the given type. */
export function feedbackPlaceholder(type: "reply" | "change_proposal"): string {
  return type === "reply" ? "Add your reply (sends to AI)..." : "What would you change?";
}

/** Submit button label for the feedback input of the given type. */
export function feedbackSubmitLabel(type: "reply" | "change_proposal"): string {
  return type === "reply" ? "Send to AI" : "Save Proposal";
}

/** Non-done feedback entries paired with their original index. */
export function visibleFeedback(issue: Issue | undefined): { fb: UserFeedback; i: number }[] {
  return (issue?.user_feedback ?? [])
    .map((fb, i) => ({ fb, i }))
    .filter((item) => item.fb.type !== "done");
}

export function genericClick(node: HTMLElement, fn: (e?: MouseEvent) => void) {
  const handler = (e: MouseEvent) => {
    e.stopPropagation();
    fn(e);
  };
  node.addEventListener("click", handler);
  const stop = (e: Event) => e.stopPropagation();
  node.addEventListener("mousedown", stop);
  return {
    destroy() {
      node.removeEventListener("click", handler);
      node.removeEventListener("mousedown", stop);
    },
  };
}
