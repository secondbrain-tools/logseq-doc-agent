import { describe, expect, it, vi } from "vitest";
import { collectConflictUuids, collectSubtreeUuids, buildTreeEdits } from "./tree-edits";
import type { MergeTreeItem } from "../../../application/services/merge-tree.service";

const item = (uuid: string, level: number, mergeData?: { currentContent?: string }) =>
  ({ uuid, level, content: `content-${uuid}`, mergeData }) as MergeTreeItem;

describe("buildTreeEdits", () => {
  it("prefers merge current content, falling back to item content", () => {
    expect(
      buildTreeEdits([
        item("a", 0, { currentContent: "merged" }),
        item("b", 0),
        item("c", 1, { currentContent: "" }),
      ]),
    ).toEqual({ a: "merged", b: "content-b", c: "content-c" });
  });
});

describe("collectConflictUuids", () => {
  it("collects only items with merge data", () => {
    expect(collectConflictUuids([item("a", 0), item("b", 0, {}), item("c", 1, {})])).toEqual([
      "b",
      "c",
    ]);
  });
});

describe("collectSubtreeUuids", () => {
  const tree = [item("root", 0), item("child1", 1), item("grand", 2), item("sibling", 1), item("other", 0)];

  it("collects consecutive deeper items, excluding the anchor", () => {
    expect(collectSubtreeUuids(tree, "root")).toEqual(["child1", "grand", "sibling"]);
  });

  it("returns empty for unknown uuid", () => {
    expect(collectSubtreeUuids(tree, "nope")).toEqual([]);
  });

  it("returns empty for a leaf", () => {
    expect(collectSubtreeUuids(tree, "grand")).toEqual([]);
  });
});
