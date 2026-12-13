import type { MergeEntity } from "../../../domain/merge/entity";
import type { MergeActionService } from "../../../application/services/merge-action.service";

export type MergeAcceptDetail = {
  content?: string;
  treeEdits?: Record<string, string>;
};

/** Filter patterns used to strip merge metadata from content. */
export function getMergeFilterPatterns(): string[] {
  const settings = (logseq.settings as Record<string, unknown>) || {};
  const patternsRaw = (settings["mergeFilterPatterns"] as string) || "logseq-doc-agent.*";
  return patternsRaw.split("\n").filter((s) => s.trim().length > 0);
}

/**
 * Apply an accept flow (delete / batch tree edits / single content edit)
 * to the merge action service. Refresh is the caller's responsibility.
 */
export async function applyAccept(
  service: MergeActionService,
  blockUuid: string,
  mergeData: MergeEntity | undefined,
  detail: MergeAcceptDetail | undefined,
  patterns: string[],
): Promise<void> {
  if (mergeData?.type === "delete") {
    await service.acceptDelete(blockUuid);
    return;
  }
  if (detail?.treeEdits) {
    await service.acceptBatchMerge(detail.treeEdits, patterns);
    return;
  }
  if (typeof detail?.content === "string") {
    await service.acceptMerge(blockUuid, detail.content, patterns);
  }
}
