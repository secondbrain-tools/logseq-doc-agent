import type { MergeActionService } from "../../../application/services/merge-action.service";
import {
  LDA_MERGE_PROPERTY,
  LDA_MERGE_PROPERTY_CAMEL,
} from "../../../domain/logseq/properties";
import { getMergeFilterPatterns, type MergeAcceptDetail } from "./merge-accept";

type BlockLike = {
  uuid: string;
  properties?: Record<string, unknown>;
  content?: string;
  children?: BlockLike[];
};

function isMergeBlock(block: BlockLike): boolean {
  return (
    Boolean(block.properties?.[LDA_MERGE_PROPERTY_CAMEL]) ||
    Boolean(block.content?.includes(`${LDA_MERGE_PROPERTY}::`))
  );
}

/** Collect uuids of all merge blocks in a page blocks tree (recursive). */
export function collectMergeBlocks(blocks: readonly BlockLike[]): string[] {
  const uuids: string[] = [];
  for (const block of blocks) {
    if (isMergeBlock(block)) {
      uuids.push(block.uuid);
    }
    if (block.children) {
      uuids.push(...collectMergeBlocks(block.children));
    }
  }
  return uuids;
}

/** Merge block uuids for the current page, or null when no page is open. */
async function collectPageMergeUuids(): Promise<string[] | null> {
  const currentPage = await logseq.Editor.getCurrentPage();
  if (!currentPage) return null;
  const blocks = await logseq.Editor.getPageBlocksTree(currentPage.uuid);
  return collectMergeBlocks((blocks as unknown) as BlockLike[]);
}

/** Accept batch tree edits from the modal, or quick-accept every merge block on the page. */
export async function acceptAllOnPage(
  service: MergeActionService,
  detail?: MergeAcceptDetail,
): Promise<void> {
  if (detail?.treeEdits) {
    await service.acceptBatchMerge(detail.treeEdits, getMergeFilterPatterns());
    return;
  }

  const mergeUuids = await collectPageMergeUuids();
  if (!mergeUuids) return;
  for (const uuid of mergeUuids) {
    await service.quickAccept(uuid);
  }
  await logseq.UI.showMsg(`Accepted ${mergeUuids.length} merge blocks`, "success");
}

/** Revert every merge block on the current page. */
export async function revertAllOnPage(service: MergeActionService): Promise<void> {
  const mergeUuids = await collectPageMergeUuids();
  if (!mergeUuids) return;
  await service.revertMerge(mergeUuids);
  await logseq.UI.showMsg(`Reverted ${mergeUuids.length} merge blocks`, "success");
}
