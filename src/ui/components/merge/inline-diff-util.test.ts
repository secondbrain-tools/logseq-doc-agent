import { describe, expect, it } from "vitest";
import type { DiffLine } from "./diff-utils";
import {
  applyBlockLineClick,
  collectSelectedPartIds,
  decisionForSelectionAction,
  eventSelectionRanges,
  getPartIdFromNode,
  isInsideViewer,
  lineMarker,
  resolveSelectionElement,
  selectionRanges,
  toolbarPositionFor,
} from "./inline-diff-util";

function el(html: string): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = html;
  document.body.appendChild(host);
  return host;
}

describe("lineMarker", () => {
  it("maps diff line types to gutter glyphs", () => {
    expect(lineMarker("added")).toBe("+");
    expect(lineMarker("modified-new")).toBe("+");
    expect(lineMarker("removed")).toBe("-");
    expect(lineMarker("modified-old")).toBe("-");
    expect(lineMarker("modified-unified")).toBe("~");
  });

  it("renders a blank space for unchanged lines", () => {
    expect(lineMarker("common")).toBe("\u00A0");
    expect(lineMarker("anything-else")).toBe("\u00A0");
  });
});

describe("decisionForSelectionAction", () => {
  it("accept keeps added text and rejects removals", () => {
    expect(decisionForSelectionAction("accept", "added")).toBe("accept");
    expect(decisionForSelectionAction("accept", "replacement")).toBe("accept");
    expect(decisionForSelectionAction("accept", "removed")).toBe("revert");
  });

  it("revert discards added text and confirms removals", () => {
    expect(decisionForSelectionAction("revert", "added")).toBe("revert");
    expect(decisionForSelectionAction("revert", "replacement")).toBe("revert");
    expect(decisionForSelectionAction("revert", "removed")).toBe("accept");
  });

  it("leaves unchanged parts without a decision", () => {
    expect(decisionForSelectionAction("accept", "common")).toBeUndefined();
    expect(decisionForSelectionAction("revert", "modified-unified")).toBeUndefined();
  });
});

describe("applyBlockLineClick", () => {
  const lines: DiffLine[] = [
    { content: "old a", type: "removed", id: "line-0", blockId: "b1", blockRole: "old" },
    { content: "new a", type: "added", id: "line-1", blockId: "b1", blockRole: "new" },
    { content: "old b", type: "removed", id: "line-2", blockId: "b2", blockRole: "old" },
  ];

  it("clicking the new side accepts every line of the block", () => {
    expect(applyBlockLineClick({}, lines, false, "line-1", "b1", "new")).toEqual({
      "line-0": "accept",
      "line-1": "accept",
    });
  });

  it("clicking the old side reverts every line of the block", () => {
    expect(applyBlockLineClick({}, lines, false, "line-0", "b1", "old")).toEqual({
      "line-0": "revert",
      "line-1": "revert",
    });
  });

  it("only touches lines sharing the block id", () => {
    const result = applyBlockLineClick({}, lines, false, "line-2", "b2", "old");
    expect(result).toEqual({ "line-2": "revert" });
  });

  it("ctrl+click toggles only the clicked line", () => {
    expect(applyBlockLineClick({}, lines, true, "line-1", "b1", "new")).toEqual({
      "line-1": "revert",
    });
    expect(
      applyBlockLineClick({ "line-1": "revert", "line-0": "accept" }, lines, true, "line-1", "b1", "new"),
    ).toEqual({ "line-1": "accept", "line-0": "accept" });
  });

  it("does not mutate the passed decisions", () => {
    const decisions = { "line-1": "accept" } as const;
    applyBlockLineClick(decisions as Record<string, "accept" | "revert">, lines, true, "line-1", "b1", "new");
    expect(decisions).toEqual({ "line-1": "accept" });
  });
});

describe("toolbarPositionFor", () => {
  it("centers the toolbar above the selection", () => {
    expect(toolbarPositionFor({ left: 100, width: 40, top: 50 } as DOMRect)).toEqual({
      x: 120,
      y: 42,
    });
  });

  it("clamps the position so it stays on screen", () => {
    expect(toolbarPositionFor({ left: 0, width: 0, top: 0 } as DOMRect)).toEqual({ x: 10, y: 10 });
  });
});

function fakeSelection(
  ranges: Range[],
  opts: { isCollapsed?: boolean; rangeCount?: number; throwOnGet?: boolean } = {},
): Selection {
  return {
    isCollapsed: opts.isCollapsed ?? false,
    rangeCount: opts.rangeCount ?? ranges.length,
    getRangeAt: (i: number) => {
      if (opts.throwOnGet) throw new Error("no range for you");
      return ranges[i];
    },
  } as unknown as Selection;
}

describe("selectionRanges", () => {
  it("returns [] for missing, collapsed or empty selections", () => {
    expect(selectionRanges(null)).toEqual([]);
    expect(selectionRanges(fakeSelection([], { isCollapsed: true, rangeCount: 1 }))).toEqual([]);
    expect(selectionRanges(fakeSelection([]))).toEqual([]);
  });

  it("returns the selection's live ranges as-is", () => {
    const range = document.createRange();
    const result = selectionRanges(fakeSelection([range]));
    expect(result).toEqual([range]);
  });
});

describe("eventSelectionRanges", () => {
  it("clones the ranges of the event's window", () => {
    const range = document.createRange();
    range.selectNodeContents(document.body);
    const fakeWindow = { getSelection: () => fakeSelection([range]) } as unknown as Window;
    const result = eventSelectionRanges(fakeWindow);
    expect(result).toHaveLength(1);
    expect(result[0]).not.toBe(range);
    expect(result[0].startContainer).toBe(range.startContainer);
  });

  it("returns [] for collapsed selections and unclonable ranges", () => {
    const collapsedWindow = {
      getSelection: () => fakeSelection([], { isCollapsed: true, rangeCount: 1 }),
    } as unknown as Window;
    expect(eventSelectionRanges(collapsedWindow)).toEqual([]);

    const throwingWindow = {
      getSelection: () => fakeSelection([], { throwOnGet: true, rangeCount: 1 }),
    } as unknown as Window;
    expect(eventSelectionRanges(throwingWindow)).toEqual([]);
  });
});

describe("resolveSelectionElement and isInsideViewer", () => {
  const host = el(
    `<div class="diff-viewer" id="viewer-a"><span id="wrap">word</span></div>` +
      `<div class="diff-viewer" id="viewer-b"><span id="other">text</span></div>`,
  );
  const viewerA = host.querySelector<HTMLElement>("#viewer-a")!;

  it("resolves an element common ancestor to itself", () => {
    const range = document.createRange();
    range.selectNodeContents(host.querySelector("#wrap")!);
    expect(resolveSelectionElement(range)).toBe(host.querySelector("#wrap"));
  });

  it("resolves a text-node common ancestor to its parent element", () => {
    const text = host.querySelector("#wrap")!.firstChild!;
    const range = document.createRange();
    range.setStart(text, 1);
    range.setEnd(text, 3);
    expect(range.commonAncestorContainer.nodeType).toBe(3);
    expect(resolveSelectionElement(range)).toBe(host.querySelector("#wrap"));
  });

  it("accepts only selections inside the given viewer", () => {
    const wrap = host.querySelector("#wrap") as HTMLElement;
    const other = host.querySelector("#other") as HTMLElement;
    expect(isInsideViewer(wrap, viewerA)).toBe(true);
    expect(isInsideViewer(other, viewerA)).toBe(false);
    expect(isInsideViewer(host, viewerA)).toBe(false);
  });
});

describe("getPartIdFromNode", () => {
  const host = el(
    `<div class="diff-viewer" id="viewer">` +
      `<span data-part-id="p0">alpha </span>` +
      `<span data-part-id="p1"><b>beta</b></span>` +
      `<span id="plain">gamma</span>` +
      `</div>`,
  );
  const viewer = host.querySelector<HTMLElement>("#viewer")!;
  const p0 = host.querySelector<HTMLElement>("[data-part-id='p0']")!;
  const p1 = host.querySelector<HTMLElement>("[data-part-id='p1']")!;
  const bold = host.querySelector<HTMLElement>("b")!;
  const plain = host.querySelector<HTMLElement>("#plain")!;

  it("reads data-part-id from the element itself", () => {
    expect(getPartIdFromNode(p0, viewer)).toBe("p0");
  });

  it("walks up from nested elements to the nearest part id", () => {
    expect(getPartIdFromNode(bold, viewer)).toBe("p1");
  });

  it("stops the walk at the boundary element", () => {
    expect(getPartIdFromNode(p1, p1)).toBeNull();
    expect(getPartIdFromNode(bold, p1)).toBeNull();
  });

  it("for text nodes only looks at the direct parent", () => {
    expect(getPartIdFromNode(p0.firstChild, viewer)).toBe("p0");
    // parent has no part id, and the walk must not continue past it
    expect(getPartIdFromNode(plain.firstChild, viewer)).toBeNull();
  });
});

describe("collectSelectedPartIds", () => {
  const host = el(
    `<div class="diff-viewer" id="viewer">` +
      `<span data-part-id="p0">alpha </span>` +
      `<span data-part-id="p1">beta</span>` +
      `<span data-part-id="p2">gamma</span>` +
      `<span id="plain">delta</span>` +
      `</div>`,
  );
  const viewer = host.querySelector<HTMLElement>("#viewer")!;

  function textRange(from: Text, a: number, to: Text, b: number): Range {
    const range = document.createRange();
    range.setStart(from, a);
    range.setEnd(to, b);
    return range;
  }

  it("collects the part ids covered by the selection in DOM order", () => {
    const texts = host.querySelectorAll<HTMLElement>("[data-part-id]");
    const result = collectSelectedPartIds(
      textRange(texts[0].firstChild as Text, 2, texts[1].firstChild as Text, 2),
      viewer,
    );
    expect(result).toEqual(["p0", "p1"]);
  });

  it("does not include parts outside the range", () => {
    const texts = host.querySelectorAll<HTMLElement>("[data-part-id]");
    const result = collectSelectedPartIds(
      textRange(texts[1].firstChild as Text, 0, texts[1].firstChild as Text, 4),
      viewer,
    );
    expect(result).toEqual(["p1"]);
  });

  it("ignores text whose parent carries no part id", () => {
    const plain = host.querySelector<HTMLElement>("#plain")!;
    const result = collectSelectedPartIds(
      textRange(plain.firstChild as Text, 0, plain.firstChild as Text, 5),
      viewer,
    );
    expect(result).toEqual([]);
  });
});
