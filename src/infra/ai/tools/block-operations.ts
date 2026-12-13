import { type ParsedBlock, type InsertedNode } from "./subtree-parser";
import type { MergeEntity } from "../../../domain/merge/entity";
import { LDA_MERGE_PROPERTY } from "../../../domain/logseq/properties";
import { getCurrentLogseqApi } from "../../logseq";

/**
 * Recursively inserts a parsed block tree into Logseq.
 *
 * @param parentUuid The UUID of the parent block to insert under
 * @param node The ParsedBlock to insert
 * @param options Options for the insertBlock call (only used for root)
 * @param merge Whether to add merge metadata
 * @returns InsertedNode with IDs and any errors
 */
export async function insertSubtreeRecursive(
  parentUuid: string,
  node: ParsedBlock,
  options: any,
  merge: boolean,
): Promise<InsertedNode> {
  const logseq = getCurrentLogseqApi();

  const result: InsertedNode = {
    id: "unknown",
    content: node.content,
    children: [],
  };

  try {
    // Build insert options including properties
    const insertOptions: any = { ...options };
    if (Object.keys(node.properties).length > 0) {
      insertOptions.properties = node.properties;
    }

    // Insert the block
    const newBlock = await logseq.insertBlock(parentUuid, node.content, insertOptions);

    if (!newBlock) {
      result.error = "Failed to insert block";
      return result;
    }

    // Get the block ID
    let blockId: number | undefined = newBlock.id;
    if (blockId === undefined && newBlock.uuid) {
      const fetchedBlock = await logseq.getBlock(newBlock.uuid);
      blockId = fetchedBlock?.id;
    }
    result.id = blockId !== undefined ? blockId : "unknown";

    if (node.ordered && newBlock.uuid) {
      await logseq.upsertBlockProperty(newBlock.uuid, "logseq.order-list-type", "number");
    }

    if (merge && newBlock.uuid) {
      const mergeData: MergeEntity = { type: "add" };
      await logseq.upsertBlockProperty(
        newBlock.uuid,
        LDA_MERGE_PROPERTY,
        JSON.stringify(mergeData),
      );
    }

    // Recursively insert children (children don't use the anchor options)
    for (const child of node.children) {
      const childResult = await insertSubtreeRecursive(
        newBlock.uuid,
        child,
        {}, // Children are always inserted as children of their parent
        merge,
      );
      result.children.push(childResult);

      // If child had an error, propagate it up
      if (childResult.error && !result.error) {
        result.error = `Child error: ${childResult.error}`;
      }
    }
  } catch (e) {
    result.error = String(e);
  }

  return result;
}
