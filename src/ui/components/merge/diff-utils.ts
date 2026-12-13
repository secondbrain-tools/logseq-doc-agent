import * as Diff from "diff";

// Thresholds for intra-line highlighting
const SIMILARITY_THRESHOLD = 0.4;
const MAX_LENGTH_THRESHOLD = 300;

type IntraLinePart = {
  type: "common" | "added" | "removed";
  text: string;
};

type UnifiedPart = {
  type: "common" | "added" | "removed" | "replacement";
  text?: string;
  removedText?: string;
  addedText?: string;
  // Unique ID for tracking decisions (lineIndex-partIndex)
  id?: string;
};

export type DiffLine = {
  content: string;
  type: "common" | "added" | "removed" | "modified-old" | "modified-new" | "modified-unified";
  originalLineNumber?: number;
  newLineNumber?: number;
  intraLineParts?: IntraLinePart[];
  unifiedParts?: UnifiedPart[];
  lineIndex?: number;
  isPureAdded?: boolean;
  isPureRemoved?: boolean;
  id?: string; // Unique ID for this line's decision
  blockId?: string; // Shared ID for all lines in a replacement block (for block-level toggle)
  blockRole?: "new" | "old"; // Which side of the block this line belongs to
};

export type PartDecisions = Record<string, "accept" | "revert">;

// Helper to generate part ID
function getPartId(lineIndex: number, partIndex: number): string {
  return `${lineIndex}-${partIndex}`;
}

function getLineId(lineIndex: number): string {
  return `line-${lineIndex}`;
}

// Levenshtein distance for similarity calculation
function levenshteinDistance(a: string, b: string): number {
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  const matrix: number[][] = [];
  for (let i = 0; i <= b.length; i++) {
    matrix[i] = [i];
  }
  for (let j = 0; j <= a.length; j++) {
    matrix[0][j] = j;
  }
  for (let i = 1; i <= b.length; i++) {
    for (let j = 1; j <= a.length; j++) {
      if (b.charAt(i - 1) === a.charAt(j - 1)) {
        matrix[i][j] = matrix[i - 1][j - 1];
      } else {
        matrix[i][j] = Math.min(
          matrix[i - 1][j - 1] + 1,
          matrix[i][j - 1] + 1,
          matrix[i - 1][j] + 1,
        );
      }
    }
  }
  return matrix[b.length][a.length];
}

export function similarity(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  return 1 - levenshteinDistance(a, b) / maxLen;
}

// Compute intra-line diff parts
function computeIntraLineParts(
  oldLine: string,
  newLine: string,
): { oldParts: IntraLinePart[]; newParts: IntraLinePart[] } {
  const wordDiff = Diff.diffWordsWithSpace(oldLine, newLine);
  const oldParts: IntraLinePart[] = [];
  const newParts: IntraLinePart[] = [];

  for (const part of wordDiff) {
    if (part.added) {
      newParts.push({ text: part.value, type: "added" });
    } else if (part.removed) {
      oldParts.push({ text: part.value, type: "removed" });
    } else {
      oldParts.push({ text: part.value, type: "common" });
      newParts.push({ text: part.value, type: "common" });
    }
  }

  return { oldParts, newParts };
}

// Check if intra-line highlighting is worth showing
function shouldShowIntraLine(
  oldLine: string,
  newLine: string,
  parts: { oldParts: IntraLinePart[]; newParts: IntraLinePart[] },
): boolean {
  const maxLen = Math.max(oldLine.length, newLine.length);

  // Skip if line is too long
  if (maxLen > MAX_LENGTH_THRESHOLD) return false;

  // Calculate change ratio
  let changedChars = 0;
  for (const part of parts.oldParts) {
    if (part.type === "removed") changedChars += part.text.length;
  }
  for (const part of parts.newParts) {
    if (part.type === "added") changedChars += part.text.length;
  }

  const changeRatio = changedChars / (2 * maxLen); // Normalize by both lines
  // Using a default of 0.5 since we didn't export it before
  return changeRatio <= 0.5;
}

export function computeUnifiedParts(wordDiff: Diff.Change[], lineIndex: number): UnifiedPart[] {
  const parts: UnifiedPart[] = [];
  let i = 0;
  let pIndex = 0;
  while (i < wordDiff.length) {
    const current = wordDiff[i];

    // Check for replacement (removed followed immediately by added)
    if (current.removed && i + 1 < wordDiff.length && wordDiff[i + 1].added) {
      const next = wordDiff[i + 1];
      parts.push({
        type: "replacement",
        removedText: current.value,
        addedText: next.value,
        id: getPartId(lineIndex, pIndex++),
      });
      i += 2;
      continue;
    }

    if (current.added) {
      parts.push({
        type: "added",
        text: current.value,
        id: getPartId(lineIndex, pIndex++),
      });
    } else if (current.removed) {
      parts.push({
        type: "removed",
        text: current.value,
        id: getPartId(lineIndex, pIndex++),
      });
    } else {
      parts.push({
        type: "common",
        text: current.value,
        id: getPartId(lineIndex, pIndex++),
      });
    }
    i++;
  }
  return parts;
}

// ---------------------------------------------------------------------------
// calculateDiffLines helpers
// ---------------------------------------------------------------------------

type RawLine = {
  content: string;
  type: "common" | "added" | "removed";
};

/** Step A: flatten diff changes into raw per-line entries. */
function collectRawLines(changes: Diff.Change[]): RawLine[] {
  const rawLines: RawLine[] = [];

  changes.forEach((part) => {
    const partLines = part.value.split("\n");
    if (partLines.length > 0 && partLines[partLines.length - 1] === "") {
      partLines.pop();
    }

    const type: RawLine["type"] = part.added ? "added" : part.removed ? "removed" : "common";
    partLines.forEach((line) => {
      rawLines.push({ content: line, type });
    });
  });

  return rawLines;
}

/** Mutable state shared by the line-builder helpers. */
type LineBuilderState = {
  lines: DiffLine[];
  oldCounter: number;
  newCounter: number;
  decisions: PartDecisions;
  mode: "lines" | "words";
};

/** Register a decision id as "accept" unless already decided. */
function defaultDecision(decisions: PartDecisions, id: string): void {
  if (!decisions[id]) decisions[id] = "accept";
}

/** Collect the run of consecutive removed lines starting at i, then added lines after. */
function collectRemovedAddedRun(
  rawLines: RawLine[],
  start: number,
): { removedLines: string[]; addedLines: string[]; addedStart: number; next: number } {
  const removedLines: string[] = [];
  let j = start;
  while (j < rawLines.length && rawLines[j].type === "removed") {
    removedLines.push(rawLines[j].content);
    j++;
  }

  const addedStart = j;
  const addedLines: string[] = [];
  while (j < rawLines.length && rawLines[j].type === "added") {
    addedLines.push(rawLines[j].content);
    j++;
  }

  return { removedLines, addedLines, next: j, addedStart };
}

/** One similar pair rendered as a single unified word-diff line. */
function buildModifiedUnifiedLine(
  state: LineBuilderState,
  oldLine: string,
  newLine: string,
  lineIndex: number,
  blockId: string,
): void {
  // Legacy intra-line computation (parts are not rendered in unified mode,
  // retained to preserve prior behavior and the private helpers).
  const parts = computeIntraLineParts(oldLine, newLine);
  shouldShowIntraLine(oldLine, newLine, parts);

  const wordDiff = Diff.diffWordsWithSpace(oldLine, newLine);
  const unifiedParts = computeUnifiedParts(wordDiff, state.oldCounter);

  for (const part of unifiedParts) {
    if (part.id && part.type !== "common") {
      defaultDecision(state.decisions, part.id);
    }
  }

  state.lines.push({
    content: newLine,
    type: "modified-unified",
    originalLineNumber: state.oldCounter++,
    newLineNumber: state.newCounter++,
    unifiedParts: unifiedParts,
    lineIndex,
    blockId,
  });
}

/** One pair rendered as separate removed/added lines with individual decision ids. */
function buildPairedOldNew(
  state: LineBuilderState,
  oldLine: string,
  newLine: string,
  blockId: string,
  blockLineCounter: { value: number },
): void {
  const oldId = `${blockId}-r${blockLineCounter.value++}`;
  const newId = `${blockId}-a${blockLineCounter.value++}`;
  state.lines.push({
    content: oldLine,
    type: "removed",
    originalLineNumber: state.oldCounter++,
    id: oldId,
    blockId,
    blockRole: "old",
  });
  state.lines.push({
    content: newLine,
    type: "added",
    newLineNumber: state.newCounter++,
    id: newId,
    blockId,
    blockRole: "new",
  });
  defaultDecision(state.decisions, oldId);
  defaultDecision(state.decisions, newId);
}

/** Unpaired removed lines left over at the end of a replacement block. */
function buildTrailingRemoved(
  state: LineBuilderState,
  removedLines: string[],
  from: number,
  blockId: string,
  blockLineCounter: { value: number },
): void {
  for (let k = from; k < removedLines.length; k++) {
    const lineId = `${blockId}-r${blockLineCounter.value++}`;
    state.lines.push({
      content: removedLines[k],
      type: "removed",
      originalLineNumber: state.oldCounter++,
      id: lineId,
      blockId,
      blockRole: "old",
      isPureRemoved: true,
    });
    defaultDecision(state.decisions, lineId);
  }
}

/** Unpaired added lines left over at the end of a replacement block. */
function buildTrailingAdded(
  state: LineBuilderState,
  addedLines: string[],
  from: number,
  blockId: string,
  blockLineCounter: { value: number },
): void {
  for (let k = from; k < addedLines.length; k++) {
    const lineId = `${blockId}-a${blockLineCounter.value++}`;
    state.lines.push({
      content: addedLines[k],
      type: "added",
      newLineNumber: state.newCounter++,
      id: lineId,
      blockId,
      blockRole: "new",
      isPureAdded: true,
    });
    defaultDecision(state.decisions, lineId);
  }
}

/** Step B (replacement): pair removed+added runs into block lines. */
function buildReplacementBlock(
  state: LineBuilderState,
  removedLines: string[],
  addedLines: string[],
  mode: "lines" | "words",
  lineIndex: number,
  baseBlockId: string,
): void {
  const blockLineCounter = { value: 0 };
  const maxPairs = Math.min(removedLines.length, addedLines.length);
  // Keep using the LAST pair's ID for the tail loops below (or base if none)
  let currentBlockId = baseBlockId;

  for (let k = 0; k < maxPairs; k++) {
    currentBlockId = `${baseBlockId}-p${k}`;
    const oldLine = removedLines[k];
    const newLine = addedLines[k];

    if (mode === "words" && similarity(oldLine, newLine) >= SIMILARITY_THRESHOLD) {
      buildModifiedUnifiedLine(state, oldLine, newLine, lineIndex, currentBlockId);
    } else {
      buildPairedOldNew(state, oldLine, newLine, currentBlockId, blockLineCounter);
    }
  }

  buildTrailingRemoved(state, removedLines, maxPairs, currentBlockId, blockLineCounter);
  buildTrailingAdded(state, addedLines, maxPairs, currentBlockId, blockLineCounter);
}

/** Step B (unpaired): pure removed run followed by pure added run. */
function buildUnpairedRuns(
  state: LineBuilderState,
  removedLines: string[],
  addedLines: string[],
  removedStart: number,
  addedStart: number,
): void {
  let relIndex = 0;
  for (const line of removedLines) {
    const lineId = getLineId(removedStart + relIndex);
    state.lines.push({
      content: line,
      type: "removed",
      originalLineNumber: state.oldCounter++,
      id: lineId,
      isPureRemoved: true,
    });
    defaultDecision(state.decisions, lineId);
    relIndex++;
  }
  relIndex = 0;
  for (const line of addedLines) {
    const lineId = getLineId(addedStart + relIndex);
    state.lines.push({
      content: line,
      type: "added",
      newLineNumber: state.newCounter++,
      id: lineId,
      isPureAdded: true,
    });
    defaultDecision(state.decisions, lineId);
    relIndex++;
  }
}

/** Handle a run starting with a removed line (replacement block or pure runs). */
function buildRemovedRun(state: LineBuilderState, rawLines: RawLine[], start: number): number {
  const { removedLines, addedLines, next, addedStart } = collectRemovedAddedRun(rawLines, start);

  if (removedLines.length > 0 && addedLines.length > 0) {
    buildReplacementBlock(state, removedLines, addedLines, state.mode, start, `block-${start}`);
  } else {
    buildUnpairedRuns(state, removedLines, addedLines, start, addedStart);
  }

  return next;
}

/** Handle a lone added line (not part of a replacement block). */
function buildPureAddedLine(state: LineBuilderState, rawLines: RawLine[], index: number): void {
  const lineId = getLineId(index);
  state.lines.push({
    content: rawLines[index].content,
    type: "added",
    newLineNumber: state.newCounter++,
    lineIndex: index,
    isPureAdded: true,
    id: lineId,
  });
  defaultDecision(state.decisions, lineId);
}

export function calculateDiffLines(
  originalContent: string,
  modifiedContent: string,
  mode: "lines" | "words",
  initialDecisions: PartDecisions, // In-out parameter-like, or we return new decisions
): { diffLines: DiffLine[]; newDecisions: PartDecisions } {
  if (!originalContent && !modifiedContent)
    return { diffLines: [], newDecisions: initialDecisions };

  const changes = Diff.diffLines(originalContent || "", modifiedContent || "", {
    newlineIsToken: false,
  });

  const rawLines = collectRawLines(changes);
  const state: LineBuilderState = {
    lines: [],
    oldCounter: 1,
    newCounter: 1,
    decisions: { ...initialDecisions },
    mode,
  };

  let i = 0;
  while (i < rawLines.length) {
    const current = rawLines[i];

    if (current.type === "common") {
      state.lines.push({
        content: current.content,
        type: "common",
        originalLineNumber: state.oldCounter++,
        newLineNumber: state.newCounter++,
      });
      i++;
    } else if (current.type === "removed") {
      i = buildRemovedRun(state, rawLines, i);
    } else {
      buildPureAddedLine(state, rawLines, i);
      i++;
    }
  }

  return { diffLines: state.lines, newDecisions: state.decisions };
}

// ---------------------------------------------------------------------------
// generateContentFromDiff helpers
// ---------------------------------------------------------------------------

/** Text contributed by one unified part, honoring its decision. */
function renderReplacementPart(part: UnifiedPart, decision: "accept" | "revert"): string {
  // accepted uses addedText, reverted uses removedText
  return decision === "accept" ? part.addedText || "" : part.removedText || "";
}

function renderUnifiedPart(part: UnifiedPart, decision: "accept" | "revert"): string {
  if (part.type === "replacement") {
    return renderReplacementPart(part, decision);
  }
  if (part.type === "removed") {
    // If accepted (removal confirmed), drop text. If reverted, restore text.
    return decision === "revert" ? part.text || "" : "";
  }
  // common keeps its text; added keeps text only if accepted (dropped when reverted)
  return decision === "accept" ? part.text || "" : "";
}

/** Reconstruct a modified-unified line based on parts decisions. */
function renderUnifiedLine(line: DiffLine, decisions: PartDecisions): string {
  if (!line.unifiedParts) return "";
  let lineText = "";
  for (const part of line.unifiedParts) {
    if (!part.id) {
      lineText += part.text || "";
      continue;
    }
    lineText += renderUnifiedPart(part, decisions[part.id] || "accept");
  }
  return lineText;
}

/** Line in a replacement block: each line has its own decision. */
function renderBlockLine(line: DiffLine, decisions: PartDecisions): string {
  const decision = decisions[line.id!] || "accept";
  // New line: include if accepted. Old line: include if reverted.
  const wanted: "accept" | "revert" = line.blockRole === "new" ? "accept" : "revert";
  return decision === wanted ? line.content + "\n" : "";
}

function pureLineDecision(line: DiffLine, decisions: PartDecisions): "accept" | "revert" {
  const id = line.id || getLineId(line.lineIndex !== undefined ? line.lineIndex : 0);
  return decisions[id] || "accept";
}

/** Text contributed by a single diff line, honoring decisions. */
function renderDiffLine(line: DiffLine, decisions: PartDecisions): string {
  if (line.type === "common") {
    return line.content + "\n";
  }
  if (line.type === "modified-unified") {
    return renderUnifiedLine(line, decisions) + "\n";
  }
  if (line.blockRole && line.id) {
    return renderBlockLine(line, decisions);
  }
  if (line.isPureAdded) {
    return pureLineDecision(line, decisions) === "accept" ? line.content + "\n" : "";
  }
  if (line.isPureRemoved) {
    return pureLineDecision(line, decisions) === "revert" ? line.content + "\n" : "";
  }
  // modified-old / modified-new: legacy split/intra-line - ignored for unified gen
  return "";
}

export function generateContentFromDiff(diffLines: DiffLine[], decisions: PartDecisions): string {
  let content = "";
  for (const line of diffLines) {
    content += renderDiffLine(line, decisions);
  }
  // InlineDiff handles trailing-newline loop detection, so dropping one trailing
  // newline here is safe and keeps single-line round-trips intact.
  if (content.endsWith("\n")) content = content.slice(0, -1);
  return content;
}
