import { z } from "zod";
import { tool } from "ai";
import type { MergeEntity } from "../../../domain/merge/entity";

import { sanitizeBlockId, sanitizeContent } from "./tool-utils";
import { parseSubtree, type ParsedBlock } from "./subtree-parser";
import { insertSubtreeRecursive } from "./block-operations";
import { applyMergeLogicToTree, formatBlockTree } from "./get_logseq_document_tool";
import type { LogseqBlock } from "./types";
import {
  extractExistingMergeData,
  splitContentAttributes,
  LDA_MERGE_PROPERTY,
} from "../../../domain/logseq/properties";
import { getCurrentLogseqApi } from "../../logseq";
import type { LogseqApi } from "../../../application/ports/logseq-ports";

export const createUpdateBlockTool = (context: { merge: boolean }) =>
  tool({
    description: `Update a Logseq block with new content.
    
**Subtree Support:**
If \`parse_subtrees\` is true (default), the content can contain nested blocks using markdown list syntax.
These nested blocks will be inserted as children of the updated block (appended).

**Note on Children:**
Existing children are preserved. New children from the subtree are APPENDED.
To replace or modify specific existing children, please update them individually by their ID.

**Merge Mode:**
If merge is on (default), the block's *own* content update is added as a merge property.
Child blocks are always inserted directly (no merge property on children).

**Return Value:**
Returns the updated block and its full subtree in markdown tree format.`,
    inputSchema: z.object({
      id: z.union([z.number(), z.string()]).describe("The Logseq block ID (integer) or UUID"),
      content: z
        .string()
        .describe("The new content. Can include nested blocks if parse_subtrees is true."),
      parse_subtrees: z
        .boolean()
        .optional()
        .describe('If true (default), parse "- " and "N. " lists as nested child blocks.'),
      ordered: z
        .boolean()
        .optional()
        .describe(
          "Set to true to mark the block as an ordered (numbered) list item, false to remove ordered mode, or omit to leave unchanged.",
        ),
    }),
    execute: async ({
      id,
      content,
      parse_subtrees = true,
      ordered,
    }: {
      id: number | string;
      content: string;
      parse_subtrees?: boolean;
      ordered?: boolean;
    }) => {
      try {
        const logseq = getCurrentLogseqApi();

        const cleanId = sanitizeBlockId(id);
        const block = await logseq.getBlock(cleanId);

        if (!block || !block.uuid) {
          return `Error: Block not found for ID ${id}`;
        }
        const uuid = block.uuid;

        const { parentContent, children } = splitParentContent(content, parse_subtrees);

        if (context.merge) {
          await applyMergeUpdate(logseq, uuid, block.content || "", parentContent);
        } else {
          await logseq.updateBlock(uuid, parentContent);
        }

        await applyOrderedFlag(logseq, uuid, ordered);

        if (parse_subtrees && children.length > 0) {
          await insertChildNodes(logseq, uuid, children, context.merge);
        }

        return await fetchUpdatedTree(logseq, uuid, id, context);
      } catch (e) {
        console.error("[UpdateBlockTool] Error:", e);
        return `Error updating block: ${e}`;
      }
    },
  } as any);

/** Splits new content into the parent's own content and parsed child nodes. */
function splitParentContent(
  content: string,
  parseSubtrees: boolean,
): { parentContent: string; children: ParsedBlock[] } {
  if (parseSubtrees) {
    const parsed = parseSubtree(content);
    return { parentContent: parsed.content, children: parsed.children };
  }
  return { parentContent: sanitizeContent(content), children: [] };
}

/** Updates block content while preserving properties, then records merge metadata. */
async function applyMergeUpdate(
  logseq: LogseqApi,
  uuid: string,
  currentContent: string,
  parentContent: string,
): Promise<void> {
  const { body: currentBody, properties: existingPropsStr } =
    splitContentAttributes(currentContent);

  const existingMergeData = extractExistingMergeData(currentContent);
  const base = existingMergeData?.base || currentBody;

  const mergeData: MergeEntity = {
    type: "update",
    base,
  };

  let newBlockContent = "";
  if (existingPropsStr) {
    newBlockContent = existingPropsStr + "\n" + parentContent;
  } else {
    newBlockContent = parentContent;
  }

  await logseq.updateBlock(uuid, newBlockContent);
  await logseq.upsertBlockProperty(uuid, LDA_MERGE_PROPERTY, JSON.stringify(mergeData));
}

/** Sets, removes, or leaves untouched the ordered-list property. */
async function applyOrderedFlag(
  logseq: LogseqApi,
  uuid: string,
  ordered?: boolean,
): Promise<void> {
  if (ordered === true) {
    await logseq.upsertBlockProperty(uuid, "logseq.order-list-type", "number");
  } else if (ordered === false) {
    await logseq.removeBlockProperty(uuid, "logseq.order-list-type");
  }
}

/** Appends parsed child nodes under the updated block. */
async function insertChildNodes(
  logseq: LogseqApi,
  uuid: string,
  children: ParsedBlock[],
  merge: boolean,
): Promise<void> {
  for (const childNode of children) {
    await insertSubtreeRecursive(uuid, childNode, {}, merge);
  }
}

/** Fetches the updated block with children and renders it as a markdown tree. */
async function fetchUpdatedTree(
  logseq: LogseqApi,
  uuid: string,
  rawId: number | string,
  context: { merge: boolean },
): Promise<string> {
  const rawBlock = await logseq.getBlock(uuid, { includeChildren: true });
  if (!rawBlock) {
    return `Successfully updated block ${rawId}, but failed to retrieve it for display.`;
  }

  const updatedBlock = JSON.parse(JSON.stringify(rawBlock));
  let blocks: LogseqBlock[] = [updatedBlock];

  if (context.merge) {
    blocks = applyMergeLogicToTree(blocks, {
      ...context,
      mergeDefault: context.merge,
      mergeBoth: false,
    });
  }

  return formatBlockTree(blocks);
}

