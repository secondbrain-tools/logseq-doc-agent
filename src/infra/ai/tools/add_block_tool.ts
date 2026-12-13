import { z } from "zod";
import { tool } from "ai";
import type { MergeEntity } from "../../../domain/merge/entity";

import { sanitizeBlockId, sanitizeContent } from "./tool-utils";
import {
  parseSubtree,
  formatResultTree,
  type ParsedBlock,
  type InsertedNode,
} from "./subtree-parser";
import { insertSubtreeRecursive } from "./block-operations";
import { getCurrentLogseqApi } from "../../logseq";
import type { LogseqApi } from "../../../application/ports/logseq-ports";
import type { BlockEntity } from "@logseq/libs/dist/LSPlugin.user";

/**
 * Creates the addBlock tool with injected context.
 */
export const createAddBlockTool = (context: { merge: boolean }) =>
  tool({
    description: `Add blocks to Logseq. Supports single blocks or nested subtrees.

**Subtree syntax** (when parse_subtrees=true, the default):
- Lines starting with "- " become unordered child blocks
- Lines starting with "N. " (e.g. "1. ", "2. ") become ordered (numbered) child blocks
- Indentation (2 spaces or tab) creates nesting levels
- Properties use "prop:: value" format on indented lines under the block
- Text before the first list item becomes the root block content

**Example - Single block:**
content: "My new block"
→ Creates one block

**Example - Ordered subtree:**
content: "Root content
1. First numbered child
2. Second numbered child
   1. Nested ordered grandchild"
→ Creates numbered list blocks. Each gets logseq.order-list-type:: number set.

**Example - Subtree with properties:**
content: "Root content
- First child
  status:: todo
  - Grandchild A
  - Grandchild B
- Second child"

→ Creates nested structure. Returns markdown-style tree with IDs.

Use the \`ordered\` parameter to mark the root block as ordered regardless of syntax.

On partial failure, returns tree built so far + error.`,
    inputSchema: z.object({
      targetId: z
        .union([z.number(), z.string()])
        .describe("The Logseq ID (integer) of the target block/page to add to"),
      content: z
        .string()
        .describe(
          'Block content. Supports nested blocks using "- " (unordered) or "N. " (ordered) list syntax with indentation.',
        ),
      anchor: z
        .enum(["parent", "before", "after"])
        .optional()
        .describe('Where to insert relative to target. Default is "parent" (append as child).'),
      parse_subtrees: z
        .boolean()
        .optional()
        .describe(
          'If true (default), parse "- " and "N. " lists as nested child blocks. If false, escape lists to preserve as literal text.',
        ),
      ordered: z
        .boolean()
        .optional()
        .describe(
          "If true, mark the root inserted block as an ordered (numbered) list item by setting logseq.order-list-type:: number. Does not affect children parsed from subtree syntax.",
        ),
    }),
    execute: async ({
      targetId,
      content,
      anchor = "parent",
      parse_subtrees = true,
      ordered,
    }: {
      targetId: number | string;
      content: string;
      anchor?: "parent" | "before" | "after";
      parse_subtrees?: boolean;
      ordered?: boolean;
    }) => {
      try {
        const logseq = getCurrentLogseqApi();
        const resolved = await resolveTargetBlock(logseq, targetId);
        if ("error" in resolved) return resolved.error;

        const rootOptions = buildRootInsertOptions(anchor);

        if (!parse_subtrees) {
          return await insertSingleBlock(
            logseq,
            targetId,
            resolved.uuid,
            content,
            rootOptions,
            context,
            anchor,
            ordered,
          );
        }

        return await insertParsedSubtree(
          logseq,
          targetId,
          resolved.uuid,
          content,
          rootOptions,
          context,
          anchor,
          ordered,
        );
      } catch (e) {
        console.error("[AddBlockTool] Error:", e);
        return `Error adding block: ${e}`;
      }
    },
  } as any);

/** Result of resolving an add-target: either a UUID or a user-facing error. */
type TargetResolution = { uuid: string } | { error: string };

/**
 * Resolves the target of an insertion to a UUID, falling back to page lookup
 * when no block with the given ID exists.
 */
async function resolveTargetBlock(
  logseq: LogseqApi,
  targetId: number | string,
): Promise<TargetResolution> {
  const cleanTargetId = sanitizeBlockId(targetId);
  let targetBlock = await logseq.getBlock(cleanTargetId);
  if (!targetBlock) {
    // Fallback: Check if it's a page (getPage's declared param is narrower than
    // what the runtime accepts, so the sanitized ID needs widening)
    const pageId = cleanTargetId as unknown as string;
    targetBlock = await logseq.getPage(pageId);
  }

  if (!targetBlock || !targetBlock.uuid) {
    return { error: `Error: Could not find target block or page with ID ${targetId}` };
  }
  return { uuid: targetBlock.uuid };
}

/**
 * Logseq insertBlock options for the root block.
 * 'parent' keeps the defaults (append as child).
 */
function buildRootInsertOptions(
  anchor: "parent" | "before" | "after",
): { sibling?: boolean; before?: boolean } {
  if (anchor === "before") return { sibling: true, before: true };
  if (anchor === "after") return { sibling: true, before: false };
  return {};
}

/** Marks the root block as an ordered (numbered) list item when requested. */
async function applyOrderedFlag(
  logseq: LogseqApi,
  uuid: string | undefined,
  ordered?: boolean,
): Promise<void> {
  if (ordered && uuid) {
    await logseq.upsertBlockProperty(uuid, "logseq.order-list-type", "number");
  }
}

/** Records merge metadata on the newly inserted block. */
async function markAddedBlockForMerge(
  logseq: LogseqApi,
  newBlock: BlockEntity | null,
): Promise<void> {
  const blockUuid = newBlock?.uuid;
  if (blockUuid) {
    const mergeData: MergeEntity = { type: "add" };
    await logseq.upsertBlockProperty(
      blockUuid,
      "logseq-doc-agent.merge",
      JSON.stringify(mergeData),
    );
  }
}

/** Resolves the numeric block ID, fetching by UUID when the insert result lacks one. */
async function resolveInsertedBlockId(
  logseq: LogseqApi,
  newBlock: BlockEntity,
): Promise<number | undefined> {
  let blockId: number | undefined = newBlock.id;
  if (blockId === undefined && newBlock.uuid) {
    const fetchedBlock = await logseq.getBlock(newBlock.uuid);
    blockId = fetchedBlock?.id;
  }
  return blockId;
}

/** Legacy single-block insertion path (parse_subtrees=false). */
async function insertSingleBlock(
  logseq: LogseqApi,
  rawTargetId: number | string,
  targetUuid: string,
  content: string,
  rootOptions: { sibling?: boolean; before?: boolean },
  context: { merge: boolean },
  anchor: "parent" | "before" | "after",
  ordered?: boolean,
): Promise<string> {
  const newBlock = await logseq.insertBlock(targetUuid, sanitizeContent(content), rootOptions);
  if (!newBlock) {
    return `Error: Failed to insert block at ${rawTargetId}`;
  }

  await applyOrderedFlag(logseq, newBlock.uuid, ordered);

  if (context.merge) {
    await markAddedBlockForMerge(logseq, newBlock);
  }

  const blockId = await resolveInsertedBlockId(logseq, newBlock);
  const idStr = blockId !== undefined ? String(blockId) : "unknown";
  return `Successfully added block (id:${idStr}) ${anchor} ${rawTargetId}.`;
}

/** Default subtree insertion path: parse, insert recursively, format the result tree. */
async function insertParsedSubtree(
  logseq: LogseqApi,
  rawTargetId: number | string,
  targetUuid: string,
  content: string,
  rootOptions: { sibling?: boolean; before?: boolean },
  context: { merge: boolean },
  anchor: "parent" | "before" | "after",
  ordered?: boolean,
): Promise<string> {
  // Parse subtrees mode (default)
  const parsedTree = parseSubtree(content);

  // Apply root-level ordered flag if explicitly passed
  if (ordered === true) {
    parsedTree.ordered = true;
  }

  // Insert the tree recursively
  const insertedTree = await insertSubtreeRecursive(
    targetUuid,
    parsedTree,
    rootOptions,
    context.merge,
  );

  // Format and return the result
  const resultTree = formatResultTree(insertedTree);

  if (insertedTree.error) {
    return `Partial success (error occurred):\n${resultTree}`;
  }

  return `Successfully added subtree ${anchor} ${rawTargetId}:\n${resultTree}`;
}

/**
 * Recursively inserts a parsed block tree into Logseq.
 *
 * @param parentUuid The UUID of the parent block to insert under
 * @param node The ParsedBlock to insert
 * @param options Options for the insertBlock call (only used for root)
 * @param merge Whether to add merge metadata
 * @returns InsertedNode with IDs and any errors
 */
// Function moved to ./block-operations.ts
