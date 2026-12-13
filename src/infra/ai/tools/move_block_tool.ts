import { z } from "zod";
import { tool } from "ai";
import type { MergeEntity } from "../../../domain/merge/entity";

import { sanitizeBlockId } from "./tool-utils";
import { LDA_MERGE_PROPERTY } from "../../../domain/logseq/properties";
import { getCurrentLogseqApi } from "../../logseq";
import type { LogseqApi } from "../../../application/ports/logseq-ports";
import type { BlockEntity } from "@logseq/libs/dist/LSPlugin.user";

/**
 * Creates the moveBlock tool with injected context.
 */
export const createMoveBlockTool = (context: { merge: boolean }) =>
  tool({
    description:
      "Move a block to a new location. If merge is on, performs the move but records origin for potential revert.",
    inputSchema: z.object({
      id: z.union([z.number(), z.string()]).describe("The Logseq block ID (integer) to move"),
      targetId: z
        .union([z.number(), z.string()])
        .describe("The Logseq block ID (integer) of the target block/page to move to"),
      anchor: z
        .enum(["parent", "before", "after"])
        .optional()
        .describe('Where to move relative to target. Default is "parent" (child).'),
    }),
    execute: async ({
      id,
      targetId,
      anchor = "parent",
    }: {
      id: number | string;
      targetId: number | string;
      anchor?: "parent" | "before" | "after";
    }) => {
      try {
        const logseq = getCurrentLogseqApi();
        const found = await fetchBlockOrError(logseq, id, `Error: Could not find block ${id}`);
        if ("error" in found) return found.error;
        const foundTarget = await fetchBlockOrError(
          logseq,
          targetId,
          `Error: Could not find target ${targetId}`,
        );
        if ("error" in foundTarget) return foundTarget.error;

        const block = found.block;
        const targetUuid = foundTarget.block.uuid;

        const originalLocation = context.merge
          ? await captureOriginalLocation(logseq, block)
          : {};

        // Perform Move
        await logseq.moveBlock(block.uuid, targetUuid, buildMoveOptions(anchor));

        if (context.merge) {
          // Post-move: Update block with history
          // We don't need to touch content, just add the property
          await recordMoveOrigin(logseq, block.uuid, originalLocation);
        }

        // Fetch block content for summary
        return await buildMoveSummary(logseq, block.uuid, id, targetId, anchor);
      } catch (e) {
        console.error("[MoveBlockTool] Error:", e);
        return `Error moving block: ${e}`;
      }
    },
  } as any);

/** Result of a block lookup: either the block entity or a user-facing error. */
type BlockResolution = { block: BlockEntity } | { error: string };

/** Looks a block up by raw ID, or an error if not found. */
async function fetchBlockOrError(
  logseq: LogseqApi,
  rawId: number | string,
  notFoundMessage: string,
): Promise<BlockResolution> {
  const block = await logseq.getBlock(sanitizeBlockId(rawId));
  if (block && block.uuid) return { block };
  return { error: notFoundMessage };
}

/** Resolves a parent/sibling reference ID to its UUID, if the reference exists. */
async function resolveReferencedUuid(
  logseq: LogseqApi,
  refId: number | string | undefined,
): Promise<string | undefined> {
  if (!refId) return undefined;
  const details = await logseq.getBlock(refId);
  return details?.uuid;
}

/** Captures the block's parent and prior-sibling UUIDs BEFORE the move. */
async function captureOriginalLocation(
  logseq: LogseqApi,
  block: { parent?: { id?: number | string } | null; left?: { id?: number | string } | null },
): Promise<Pick<MergeEntity, "originalParentUuid" | "originalPriorSiblingUuid">> {
  return {
    originalParentUuid: await resolveReferencedUuid(logseq, block.parent?.id),
    originalPriorSiblingUuid: await resolveReferencedUuid(logseq, block.left?.id),
  };
}

/**
 * Logseq moveBlock options: 'parent' inserts as child of target,
 * 'before'/'after' insert as a sibling on the respective side.
 */
function buildMoveOptions(anchor: "parent" | "before" | "after"): Record<string, boolean> {
  if (anchor === "parent") return { children: true };
  if (anchor === "before") return { sibling: true, before: true };
  return { sibling: true, before: false };
}

/** Records the move origin in the merge-history property. */
async function recordMoveOrigin(
  logseq: LogseqApi,
  uuid: string,
  location: Pick<MergeEntity, "originalParentUuid" | "originalPriorSiblingUuid">,
): Promise<void> {
  const mergeData: MergeEntity = {
    type: "move",
    originalParentUuid: location.originalParentUuid,
    originalPriorSiblingUuid: location.originalPriorSiblingUuid,
  };

  await logseq.upsertBlockProperty(uuid, LDA_MERGE_PROPERTY, JSON.stringify(mergeData));
}

/** Fetch block content for the user-facing summary. */
async function buildMoveSummary(
  logseq: LogseqApi,
  uuid: string,
  rawId: number | string,
  rawTargetId: number | string,
  anchor: "parent" | "before" | "after",
): Promise<string> {
  const movedBlock = await logseq.getBlock(uuid);
  const content = movedBlock?.content || "";

  return `Moved block ${rawId} "${content.substring(0, 50)}..." ${anchor} ${rawTargetId}.`;
}
