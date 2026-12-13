import type { SnapshotBlock, SnapshotPage } from "./snapshot-parser";
import { parseSnapshot } from "./snapshot-parser";

/**
 * Normalizes content string for matching: removes markdown formatting,
 * Logseq property-style prefixes, collapses whitespace, and takes a prefix.
 */
function normalizeContent(text: string): string {
  return (
    text
      // Remove markdown headings
      .replace(/^#+\s+/, "")
      // Remove Logseq property-style prefix "Key: " at start of block
      .replace(/^[A-Z][^:]{0,40}:\s+/, "")
      // Remove bold/italic
      .replace(/[*_]/g, "")
      // Collapse whitespace
      .replace(/\s+/g, " ")
      .trim()
      .substring(0, 60)
  );
}

/**
 * Extracts the embedded getLogseqDocument context from a chatlog's user message.
 */
export function extractChatlogContext(chatlog: any): string | null {
  for (const msg of chatlog.messages) {
    if (msg.role !== "user" || !msg.parts) continue;
    for (const part of msg.parts) {
      if (part.type === "context" && part.contextContent) {
        return part.contextContent;
      }
    }
  }
  return null;
}

/**
 * Builds a flat index: normalized content → block id for all blocks in a tree.
 */
function buildContentIndex(
  blocks: SnapshotBlock[],
  index: Map<string, number> = new Map(),
): Map<string, number> {
  for (const block of blocks) {
    const key = normalizeContent(block.content);
    if (key.length > 0) {
      index.set(key, block.id);
    }
    buildContentIndex(block.children, index);
  }
  return index;
}

/**
 * Matches blocks between two trees by **content** (not by position).
 * This handles the case where Logseq assigns IDs in a different order
 * than the tree display order (which is common).
 */
export function buildIdRemap(
  sourceTree: SnapshotPage,
  targetTree: SnapshotPage,
): Map<number, number> {
  const map = new Map<number, number>();

  // Map page IDs
  map.set(sourceTree.pageId, targetTree.pageId);

  // Build a content→id index from the target tree
  const targetIndex = buildContentIndex(targetTree.blocks);

  // Walk the source tree and look up each block by content
  function matchRecursive(blocks: SnapshotBlock[]) {
    for (const block of blocks) {
      matchBlock(block, targetIndex, map);
      matchRecursive(block.children);
    }
  }

  matchRecursive(sourceTree.blocks);
  return map;
}

/**
 * Fallback: substring match for edited content (prefix added/removed).
 * Returns the first fuzzy target match, or null when none exists.
 */
function findFuzzyMatch(
  key: string,
  targetIndex: Map<string, number>,
): { id: number; key: string } | null {
  for (const [targetKey, targetId] of targetIndex) {
    if (targetKey.includes(key) || key.includes(targetKey)) {
      return { id: targetId, key: targetKey };
    }
  }
  return null;
}

/**
 * Matches one source block against the target index: exact content first,
 * then fuzzy substring fallback.
 */
function matchBlock(
  block: SnapshotBlock,
  targetIndex: Map<string, number>,
  map: Map<number, number>,
): void {
  const key = normalizeContent(block.content);
  if (key.length === 0) return;

  const exactId = targetIndex.get(key);
  if (exactId !== undefined) {
    map.set(block.id, exactId);
    return;
  }

  const fuzzy = findFuzzyMatch(key, targetIndex);
  if (fuzzy) {
    console.log(
      `[IdRemapper] Fuzzy match: source ${block.id} "${key}" ~ target ${fuzzy.id} "${fuzzy.key}"`,
    );
    map.set(block.id, fuzzy.id);
  } else {
    console.warn(`[IdRemapper] No match for source block ${block.id}: "${key}"`);
  }
}

/**
 * Chains two ID maps: sourceId → middleId → targetId.
 */
export function chainIdMaps(
  aToB: Map<number, number>,
  bToC: Map<number, number>,
): Map<number, number> {
  const chained = new Map<number, number>();
  for (const [a, b] of aToB) {
    const c = bToC.get(b);
    if (c !== undefined) {
      chained.set(a, c);
    } else {
      console.warn(`[IdRemapper] Chain broken: ${a} → ${b} → ? (no mapping)`);
    }
  }
  return chained;
}

/**
 * Builds a full remap from chatlog IDs → current Logseq IDs.
 *
 * Chains: chatlog context IDs → snapshot IDs → current IDs,
 * all matched by content (not position).
 */
export function buildFullRemap(
  chatlogContextText: string,
  snapshotText: string,
  currentText: string,
): Map<number, number> {
  const chatlogTree = parseSnapshot(chatlogContextText);
  const snapshotTree = parseSnapshot(snapshotText);
  const currentTree = parseSnapshot(currentText);

  const chatlogToSnapshot = buildIdRemap(chatlogTree, snapshotTree);
  const snapshotToCurrent = buildIdRemap(snapshotTree, currentTree);

  return chainIdMaps(chatlogToSnapshot, snapshotToCurrent);
}

/** Tool-call argument fields that hold block IDs eligible for remapping. */
const REMAPPABLE_ID_FIELDS = ["id", "targetId", "parentId"] as const;

/**
 * Shape of a chatlog message part carrying tool-call arguments.
 * The chatlog input is untyped JSON, so these fields are only structural hints.
 */
interface ChatlogToolPart {
  type?: unknown;
  toolName?: unknown;
  toolArgs?: Record<string, unknown>;
}

/** Shape of one chatlog message (structural hint over untyped JSON). */
interface ChatlogMessage {
  parts?: ChatlogToolPart[];
}

/**
 * Rewrites the remappable numeric ID fields of one tool-call argument object.
 */
function remapToolCallIds(args: Record<string, unknown>, idMap: Map<number, number>): void {
  for (const field of REMAPPABLE_ID_FIELDS) {
    const oldId = args[field];
    if (typeof oldId !== "number") continue;
    const newId = idMap.get(oldId);
    if (newId === undefined) {
      console.warn(`[IdRemapper] Tool call referenced ID ${oldId} but no remap available.`);
      continue;
    }
    args[field] = newId;
  }
}

/**
 * Rewrites the embedded document reference of a getLogseqDocument tool call.
 */
function remapDocumentArg(args: Record<string, unknown>, idMap: Map<number, number>): void {
  if (typeof args.document !== "string") return;
  const num = parseInt(args.document, 10);
  const newId = idMap.get(num);
  if (!isNaN(num) && newId !== undefined) {
    args.document = String(newId);
  }
}

/** Remaps a single message part when it carries tool-call arguments. */
function remapToolCallPart(part: ChatlogToolPart, idMap: Map<number, number>): void {
  const isToolCall = part.type === "tool_call" || part.type === "tool-call";
  if (!isToolCall || !part.toolArgs) return;

  remapToolCallIds(part.toolArgs, idMap);
  if (part.toolName === "getLogseqDocument") {
    remapDocumentArg(part.toolArgs, idMap);
  }
}

/** Remaps every tool-call part of one chatlog message. */
function remapMessage(message: ChatlogMessage, idMap: Map<number, number>): void {
  const parts = message.parts;
  if (!Array.isArray(parts)) return;

  for (const part of parts) {
    remapToolCallPart(part, idMap);
  }
}

/**
 * Traverses a chatlog structure and rewrites all 'id' and 'targetId' fields
 * in 'tool_call' arguments using the provided remapping table.
 */
export function remapChatlog(chatlog: any, idMap: Map<number, number>): any {
  const remapped = structuredClone(chatlog);
  const messages = remapped.messages;

  if (!Array.isArray(messages)) {
    return remapped;
  }

  for (const msg of messages) {
    remapMessage(msg, idMap);
  }

  return remapped;
}
