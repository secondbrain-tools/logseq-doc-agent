import { describe, expect, it } from "vitest";
import { collectMergeBlocks } from "./page-merge-actions";

describe("collectMergeBlocks", () => {
  it("matches camelCase property or raw property marker, recursively", () => {
    const blocks = [
      { uuid: "a", properties: { "logseqDocAgent.merge": true } },
      { uuid: "b", content: "text\nlogseq-doc-agent.merge:: yes" },
      { uuid: "c", properties: {}, content: "plain" },
      {
        uuid: "d",
        properties: {},
        children: [
          { uuid: "e", properties: { "logseqDocAgent.merge": "x" } },
          { uuid: "f", content: "no match" },
        ],
      },
    ];
    expect(collectMergeBlocks(blocks)).toEqual(["a", "b", "e"]);
  });

  it("returns empty for no matches", () => {
    expect(collectMergeBlocks([{ uuid: "a", content: "hello" }])).toEqual([]);
  });
});
