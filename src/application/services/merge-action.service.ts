import {
  filterProperties,
  LDA_MERGE_PROPERTY,
  LDA_MERGE_PROPERTY_CAMEL,
} from "../../domain/logseq/properties";
import { getCurrentLogseqApi } from "../../infra/logseq";

export class MergeActionService {
  /**
   * Accepts a merge for a single block, preserving properties via live fetch.
   */
  async acceptMerge(uuid: string, content: string, filterPatterns: string[]): Promise<void> {
    const logseqApi = getCurrentLogseqApi();
    let finalContent = content;

    // Live Preservation: Fetch block to get ignored properties
    try {
      const currentBlock = await logseqApi.getBlock(uuid);

      if (currentBlock && currentBlock.content) {
        const [_, header] = filterProperties(currentBlock.content, filterPatterns);

        if (header) {
          // Prepend header manually to force position at the top
          if (finalContent.startsWith("\n")) {
            finalContent = header + finalContent;
          } else {
            finalContent = header + "\n" + finalContent;
          }
        }
      }
    } catch (err) {
      console.warn(
        `[MergeActionService] Failed to fetch live block ${uuid} for property preservation. Using content as-is.`,
        err,
      );
    }

    // Update block with manually constructed content (properties at top)
    await logseqApi.updateBlock(uuid, finalContent);

    // Also remove merge property
    await logseqApi.removeBlockProperty(uuid, LDA_MERGE_PROPERTY);
  }

  /**
   * Accepts a batch of merges (tree mode).
   */
  async acceptBatchMerge(edits: Record<string, string>, filterPatterns: string[]): Promise<void> {
    const uuids = Object.keys(edits);
    console.log(`[MergeActionService] Processing batch update for ${uuids.length} blocks.`);

    for (const uuid of uuids) {
      await this.acceptMerge(uuid, edits[uuid], filterPatterns);
    }
  }

  /**
   * Reverts a merge.
   */
  async revertMerge(uuids: string[]): Promise<void> {
    const logseqApi = getCurrentLogseqApi();
    console.log(`[MergeActionService] Reverting for ${uuids.length} blocks.`);

    for (const uuid of uuids) {
      try {
        const mergeData = await this.extractMergeData(uuid);

        if (mergeData) {
          if (mergeData.type === "add") {
            await logseqApi.deleteBlock(uuid);
            continue;
          } else if (mergeData.type === "update" && mergeData.base !== undefined) {
            await logseqApi.updateBlock(uuid, mergeData.base);
          }
        }

        await logseqApi.removeBlockProperty(uuid, LDA_MERGE_PROPERTY);
      } catch (e) {
        console.warn(`[MergeActionService] Error reverting block ${uuid}:`, e);
        await logseqApi.removeBlockProperty(uuid, LDA_MERGE_PROPERTY);
      }
    }
  }

  /**
   * Quick accept: removes merge property from current block, keeping content as-is.
   */
  async quickAccept(uuid: string): Promise<void> {
    await getCurrentLogseqApi().removeBlockProperty(uuid, LDA_MERGE_PROPERTY);
  }

  /**
   * Accepts a delete merge by removing the block.
   */
  async acceptDelete(uuid: string): Promise<void> {
    await getCurrentLogseqApi().deleteBlock(uuid);
  }

  /**
   * Quick accept with children: removes merge property from block and all descendants.
   */
  async quickAcceptWithChildren(uuid: string): Promise<void> {
    const logseqApi = getCurrentLogseqApi();
    const block = await logseqApi.getBlock(uuid, { includeChildren: true });
    if (!block) {
      console.warn(`[MergeActionService] Block not found: ${uuid}`);
      return;
    }

    const uuids = this.getDescendantUuids(block);
    for (const u of uuids) {
      await logseqApi.removeBlockProperty(u, LDA_MERGE_PROPERTY);
    }
  }

  /**
   * Reverts merge for a block and all its descendants.
   */
  async revertMergeWithChildren(uuid: string): Promise<void> {
    const block = await getCurrentLogseqApi().getBlock(uuid, { includeChildren: true });
    if (!block) {
      console.warn(`[MergeActionService] Block not found: ${uuid}`);
      return;
    }

    const uuids = this.getDescendantUuids(block);
    await this.revertMerge(uuids);
  }

  // --- Private Helpers ---

  private getDescendantUuids(block: any): string[] {
    const uuids: string[] = [];
    const traverse = (b: any) => {
      if (b.uuid) uuids.push(b.uuid);
      if (b.children && Array.isArray(b.children)) {
        for (const child of b.children) {
          traverse(child);
        }
      }
    };
    traverse(block);
    return uuids;
  }

  // Logseq may store the property under its original or camelCase-normalized name
  private pickMergeProperty(properties: Record<string, unknown> | undefined): unknown {
    if (!properties) {
      return undefined;
    }
    return properties[LDA_MERGE_PROPERTY] || properties[LDA_MERGE_PROPERTY_CAMEL];
  }

  private splitMergeProperty(prop: unknown): { rawContent: string | null; mergeData: unknown } {
    if (typeof prop === "string") {
      return { rawContent: prop, mergeData: null };
    }
    return { rawContent: null, mergeData: prop };
  }

  private matchMergeContent(content: string): string | null {
    const match = content.match(new RegExp(`${LDA_MERGE_PROPERTY}::\\s*(.+)`));
    return match && match[1] ? match[1] : null;
  }

  private parseMergeJson(rawContent: string, uuid: string): unknown {
    try {
      return JSON.parse(rawContent);
    } catch (e) {
      console.warn(`[MergeActionService] Failed to parse merge data for ${uuid}`, e);
      return null;
    }
  }

  // Property object wins; otherwise fall back to the raw value (property string or content line)
  private resolveMergeData(
    properties: Record<string, unknown> | undefined,
    content: string | undefined,
    uuid: string,
  ): unknown {
    const { rawContent, mergeData } = this.splitMergeProperty(this.pickMergeProperty(properties));
    if (mergeData) {
      return mergeData;
    }

    const raw = rawContent ?? (content ? this.matchMergeContent(content) : null);
    if (!raw) {
      return null;
    }
    return this.parseMergeJson(raw, uuid);
  }

  private async extractMergeData(uuid: string): Promise<any> {
    const block = await getCurrentLogseqApi().getBlock(uuid);
    if (!block) {
      console.warn(`[MergeActionService] Block ${uuid} could not be fetched.`);
      return null;
    }

    return this.resolveMergeData(block.properties, block.content, uuid);
  }
}
