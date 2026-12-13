import { describe, expect, it } from "vitest";
import { processMergeTree, processMergeTreeItem } from "./merge-tree-process";
import type { MergeTreeItem } from "../../../application/services/merge-tree.service";

const patterns = ["logseq-doc-agent.*"];

const makeItem = (over: Partial<MergeTreeItem> = {}): MergeTreeItem =>
  ({
    uuid: "u1",
    level: 0,
    content: "text\nlogseq-doc-agent.merge:: done",
    mergeData: {
      type: "update",
      currentContent: "raw",
      base: "base\nlogseq-doc-agent.merge:: x",
    },
    ...over,
  }) as unknown as MergeTreeItem;

describe("processMergeTreeItem", () => {
  it("strips merge properties from content, base and current content", () => {
    const out = processMergeTreeItem(
      makeItem({ mergeData: { type: "update", currentContent: "raw\nlogseq-doc-agent.merge:: y", base: "base\nlogseq-doc-agent.merge:: x" } } as Partial<MergeTreeItem>),
      patterns,
    );
    expect(out.content).toBe("text");
    expect(out.mergeData?.base).toBe("base");
    // currentContent is replaced by the filtered item content
    expect(out.mergeData?.currentContent).toBe("text");
  });

  it("does not mutate the input item", () => {
    const input = makeItem();
    processMergeTreeItem(input, patterns);
    expect(input.content).toContain("logseq-doc-agent.merge:: done");
    expect(input.mergeData?.base).toContain("logseq-doc-agent.merge:: x");
  });

  it("clears current content for delete merges", () => {
    const out = processMergeTreeItem(
      makeItem({ mergeData: { type: "delete", currentContent: "raw" } } as Partial<MergeTreeItem>),
      patterns,
    );
    expect(out.mergeData?.currentContent).toBe("");
  });

  it("passes through items without merge data", () => {
    const out = processMergeTreeItem(makeItem({ mergeData: undefined }), patterns);
    expect(out.mergeData).toBeUndefined();
    expect(out.content).toBe("text");
  });
});

describe("processMergeTree", () => {
  it("maps every item", () => {
    const tree = [makeItem({ uuid: "a" }), makeItem({ uuid: "b", mergeData: undefined })];
    const out = processMergeTree(tree, patterns);
    expect(out.map((i) => i.uuid)).toEqual(["a", "b"]);
    expect(out[0].content).toBe("text");
  });
});
