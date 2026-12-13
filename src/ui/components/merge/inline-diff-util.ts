import type { DiffLine, PartDecisions } from "./diff-utils";

export type SelectionAction = "accept" | "revert";

type ToolbarPosition = { x: number; y: number };

/** Live ranges of a usable selection ([] when the selection is collapsed or empty). */
export function selectionRanges(selection: Selection | null): Range[] {
  const ranges: Range[] = [];
  if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
    for (let i = 0; i < selection.rangeCount; i++) {
      ranges.push(selection.getRangeAt(i));
    }
  }
  return ranges;
}

/** Cloned ranges from the window the event originated in (Logseq iframe safety). */
export function eventSelectionRanges(view: Window): Range[] {
  const ranges: Range[] = [];
  const selection = view.getSelection();
  if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
    for (let i = 0; i < selection.rangeCount; i++) {
      try {
        ranges.push(selection.getRangeAt(i).cloneRange());
      } catch {
        /* ignore ranges the engine refuses to clone */
      }
    }
  }
  return ranges;
}

/** Element containing the selection's common ancestor (resolved through text nodes). */
export function resolveSelectionElement(range: Range): HTMLElement {
  let container: Node | null = range.commonAncestorContainer;
  if (container.nodeType === 3) container = container.parentElement;
  return container as HTMLElement;
}

/** Whether the element sits inside the given diff viewer (and not a different one). */
export function isInsideViewer(element: HTMLElement, viewer: HTMLElement): boolean {
  const closestViewer = element.closest(".diff-viewer");
  return !!closestViewer && closestViewer === viewer;
}

/** Walk up from `node` to (excluding) `boundary` and return the nearest data-part-id. */
function nearestPartId(node: Node | null, boundary: HTMLElement): string | null {
  let curr = node;
  while (curr && curr !== boundary && curr.nodeType === 1) {
    const pid = (curr as HTMLElement).dataset?.partId;
    if (pid) return pid;
    curr = curr.parentElement;
  }
  return null;
}

/**
 * Part ID for a selection node: elements walk up to `boundary`, text nodes only
 * look at their direct parent (part spans are a single element deep).
 */
export function getPartIdFromNode(node: Node | null, boundary: HTMLElement): string | null {
  // Also check if node itself is text, check parent
  if (node && node.nodeType === 3 && node.parentElement) {
    return node.parentElement.dataset?.partId || null;
  }
  return nearestPartId(node, boundary);
}

function addPartId(partIds: Set<string>, id: string | null): void {
  if (id) partIds.add(id);
}

function collectWalkedPartIds(range: Range, boundary: HTMLElement, partIds: Set<string>): void {
  // Use the document of the range's container to create the TreeWalker
  // This handles cases where nodes are in parent document (iframe scenario)
  const doc = range.commonAncestorContainer.ownerDocument || document;
  const walker = doc.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      range.intersectsNode(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP,
  });
  while (walker.nextNode()) {
    addPartId(partIds, getPartIdFromNode(walker.currentNode, boundary));
  }
}

/** Collect the data-part-id values covered by a text selection range, in DOM order. */
export function collectSelectedPartIds(range: Range, boundary: HTMLElement): string[] {
  const partIds = new Set<string>();

  // Check common ancestor first if it's a text node in a part
  if (range.commonAncestorContainer.nodeType === 3) {
    addPartId(partIds, getPartIdFromNode(range.commonAncestorContainer, boundary));
  }
  collectWalkedPartIds(range, boundary, partIds);

  // Fallbacks for the range's start and end containers
  addPartId(partIds, getPartIdFromNode(range.startContainer, boundary));
  addPartId(partIds, getPartIdFromNode(range.endContainer, boundary));

  return Array.from(partIds);
}

/** Position the toolbar above the selection, clamped so it never leaves the screen. */
export function toolbarPositionFor(rect: DOMRect): ToolbarPosition {
  return {
    x: Math.max(10, rect.left + rect.width / 2),
    y: Math.max(10, rect.top - 8),
  };
}

/**
 * Decision a toolbar action yields for a part of `type`; undefined leaves the
 * part unchanged. Accept keeps added text and rejects removals, revert the inverse.
 */
export function decisionForSelectionAction(
  action: SelectionAction,
  type: string,
): "accept" | "revert" | undefined {
  if (type === "added" || type === "replacement") return action;
  if (type === "removed") return action === "accept" ? "revert" : "accept";
  return undefined;
}

/**
 * Decisions after a click on a block line: Ctrl toggles the individual line,
 * a plain click toggles every line sharing the block.
 */
export function applyBlockLineClick(
  decisions: PartDecisions,
  diffLines: DiffLine[],
  ctrl: boolean,
  lineId: string,
  blockId: string,
  role: "new" | "old",
): PartDecisions {
  const newDecisions = { ...decisions };
  if (ctrl) {
    toggleSingleLine(newDecisions, lineId);
  } else {
    toggleWholeBlock(newDecisions, diffLines, blockId, role);
  }
  return newDecisions;
}

/** Ctrl+click: toggle individual line only. */
function toggleSingleLine(decisions: PartDecisions, lineId: string): void {
  const current = decisions[lineId] || "accept";
  decisions[lineId] = current === "accept" ? "revert" : "accept";
}

/** Default click: toggle entire block ("new" keeps new lines, "old" keeps old ones). */
function toggleWholeBlock(
  decisions: PartDecisions,
  diffLines: DiffLine[],
  blockId: string,
  role: "new" | "old",
): void {
  const targetDecision = role === "new" ? "accept" : "revert";
  for (const line of diffLines) {
    if (line.blockId === blockId && line.id) {
      decisions[line.id] = targetDecision;
    }
  }
}

/** Gutter marker glyph for a diff line type ("\u00A0" renders as blank space). */
export function lineMarker(type: string): string {
  if (type === "added" || type === "modified-new") return "+";
  if (type === "removed" || type === "modified-old") return "-";
  if (type === "modified-unified") return "~";
  return "\u00A0";
}
