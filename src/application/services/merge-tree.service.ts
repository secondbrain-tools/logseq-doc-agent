import type { BlockEntity } from "@logseq/libs/dist/LSPlugin.user";
import type { MergeEntity } from "../../domain/merge/entity";
import { LDA_MERGE_PROPERTY, LDA_MERGE_PROPERTY_CAMEL } from "../../domain/logseq/properties";
import { getCurrentLogseqApi } from "../../infra/logseq";

export interface MergeTreeItem {
  uuid: string;
  content: string;
  level: number; // 0 = root
  mergeData?: MergeEntity;
  children?: MergeTreeItem[]; // Optional if we want nested structure, but flattened is easier for UI loop
}

export class MergeTreeService {
  async getMergeTree(rootUuid: string): Promise<MergeTreeItem[]> {
    const rootBlock = await getCurrentLogseqApi().getBlock(rootUuid, {
      includeChildren: true,
    });

    if (!rootBlock) {
      return [];
    }

    const items: MergeTreeItem[] = [];
    await this.traverse(rootBlock, 0, items);
    return items;
  }

  async getPageMergeTree(pageUuid: string): Promise<MergeTreeItem[]> {
    const blocks = await getCurrentLogseqApi().getPageBlocksTree(pageUuid);
    const items: MergeTreeItem[] = [];

    // Page blocks are an array of root blocks
    for (const block of blocks) {
      await this.traverse(block, 0, items);
    }

    return items;
  }

  // Logseq normalizes properties to camelCase (e.g. logseq-doc-agent.merge -> logseqDocAgent.merge)
  // We access it directly, but check both to be safe in Sim environment.
  private extractMergeProp(properties: Record<string, unknown> | undefined): unknown {
    if (!properties) {
      return undefined;
    }
    return properties[LDA_MERGE_PROPERTY_CAMEL] || properties[LDA_MERGE_PROPERTY];
  }

  // Parse merge data if present; JSON strings are parsed, plain objects pass through
  private parseMergeEntity(raw: unknown): MergeEntity | undefined {
    if (typeof raw === "string") {
      try {
        return JSON.parse(raw);
      } catch (e) {
        /* ignore */
        return undefined;
      }
    }
    if (typeof raw === "object") {
      return raw as MergeEntity;
    }
    return undefined;
  }

  private resolveMergeData(
    properties: Record<string, unknown> | undefined,
  ): MergeEntity | undefined {
    const raw = this.extractMergeProp(properties);
    return raw ? this.parseMergeEntity(raw) : undefined;
  }

  // Naively strip the merge property line for display
  private stripMergePropertyLine(content: string): string {
    const lines = content.split("\n");
    return lines
      .filter((l) => !l.includes(`${LDA_MERGE_PROPERTY}::`))
      .join("\n")
      .trim();
  }

  private cleanContent(content: string): string {
    return content ? this.stripMergePropertyLine(content) : content;
  }

  private async traverse(block: BlockEntity, level: number, result: MergeTreeItem[]) {
    const mergeData = this.resolveMergeData(block.properties);

    // Also fetch live content (excluding properties if possible)
    // For the "Current Content" in the merge tool.
    // We want the text WITHOUT the merge property.
    const content = this.cleanContent(block.content);

    if (mergeData) {
      // Ensure currentContent is set
      mergeData.currentContent = content;
    }

    result.push({
      uuid: block.uuid,
      content: content,
      level: level,
      mergeData: mergeData,
    });

    await this.traverseChildren(block, level, result);
  }

  // Traverse children
  private async traverseChildren(block: BlockEntity, level: number, result: MergeTreeItem[]) {
    if (!block.children || !Array.isArray(block.children)) {
      return;
    }
    for (const child of block.children) {
      // Children in `includeChildren` are BlockEntity[] or [uuid, string][]?
      // Usually BlockEntity[] if fully loaded.
      // Safety check
      if (typeof child === "string" || Array.isArray(child)) {
        continue;
      }
      if (child.uuid) {
        await this.traverse(child, level + 1, result);
      }
    }
  }
}
