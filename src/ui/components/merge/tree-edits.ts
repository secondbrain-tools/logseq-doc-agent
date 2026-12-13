import type { MergeTreeItem } from "../../../application/services/merge-tree.service";

/**
 * Initial edit content per tree item uuid (prefill with merge current content).
 */
export function buildTreeEdits(items: MergeTreeItem[]): Record<string, string> {
  const edits: Record<string, string> = {};
  for (const item of items) {
    if (item.mergeData) {
      edits[item.uuid] = item.mergeData.currentContent || item.content || "";
    } else {
      edits[item.uuid] = item.content;
    }
  }
  return edits;
}

/** Uuids of items that carry pending merge data. */
export function collectConflictUuids(items: MergeTreeItem[]): string[] {
  return items.filter((item) => item.mergeData).map((item) => item.uuid);
}

/**
 * Uuids of the items below `uuid` that belong to its subtree
 * (consecutive items with a deeper level), excluding the item itself.
 */
export function collectSubtreeUuids(tree: MergeTreeItem[], uuid: string): string[] {
  const startIndex = tree.findIndex((item) => item.uuid === uuid);
  if (startIndex === -1) return [];

  const startItem = tree[startIndex];
  const uuids: string[] = [];
  for (let i = startIndex + 1; i < tree.length; i++) {
    const current = tree[i];
    if (current.level <= startItem.level) break;
    uuids.push(current.uuid);
  }
  return uuids;
}
