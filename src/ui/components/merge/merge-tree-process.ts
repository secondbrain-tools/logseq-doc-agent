import type { MergeTreeItem } from "../../../application/services/merge-tree.service";
import type { MergeEntity } from "../../../domain/merge/entity";
import { filterProperties } from "../../../domain/logseq/properties";

function applyProcessedContent(mergeData: MergeEntity, cleanContent: string, patterns: string[]) {
  if (mergeData.type === "delete") {
    mergeData.currentContent = "";
  } else {
    mergeData.currentContent = cleanContent;
  }
  if (mergeData.base) {
    const [cleanBase] = filterProperties(mergeData.base, patterns);
    mergeData.base = cleanBase;
  }
}

/** Process one tree item: filter content and clone/filter its merge data. */
export function processMergeTreeItem(item: MergeTreeItem, patterns: string[]): MergeTreeItem {
  const [cleanContent] = filterProperties(item.content, patterns);
  const mergeData = item.mergeData ? { ...item.mergeData } : undefined;

  if (mergeData) {
    applyProcessedContent(mergeData, cleanContent, patterns);
  }

  return { ...item, content: cleanContent, mergeData };
}

/** Filter every item's content and merge data (no mutation of the input tree). */
export function processMergeTree(tree: MergeTreeItem[], patterns: string[]): MergeTreeItem[] {
  return tree.map((item) => processMergeTreeItem(item, patterns));
}
