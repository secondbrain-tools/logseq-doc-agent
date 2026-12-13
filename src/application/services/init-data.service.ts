import type { BlockEntity, BlockUUIDTuple } from "@logseq/libs/dist/LSPlugin.user";
import type { LogseqApi } from "../ports/logseq-ports";
import type { ISettingsPort } from "../ports/settings-port";
import { LDA_PROMPT_NAME_PROPERTY } from "../../domain/logseq/properties";
import { builtInPrompts } from "../../domain/prompt/built-in-prompts";
import { parseSubtree, type ParsedBlock } from "../../infra/ai/tools/subtree-parser";
import { ROOT_PAGE_CONFIG } from "../../domain/logseq/root-page.content";

/**
 * Marker added to built-in prompt blocks so we can identify them on subsequent runs.
 */
const BUILTIN_MARKER_PROPERTY = "logseq-doc-agent.builtin";

/**
 * Notice block content placed at the top of the prompts page.
 */
const PROMPTS_NOTICE = `⚠️ **Built-in prompts** (marked with \`logseq-doc-agent.builtin:: <version>\`) are managed by the plugin and will be overwritten on every update. **Do not edit them here.**\nTo customise a built-in prompt, create a block with the same \`logseq-doc-agent.prompt\` value on any other page — it will take priority automatically.`;

const NOTICE_MARKER_PROPERTY = "logseq-doc-agent.notice";

/**
 * Registry of built-in prompts. Each entry will be upserted on every plugin init.
 * Children are rendered as Logseq sub-blocks and collected by the PromptRepository.
 */
interface BuiltinPrompt {
  name: string;
  content: string;
  version: number;
  children?: ParsedBlock[];
}

/**
 * Helper to build the parent block content string for a built-in prompt.
 */
function builtinBlock(name: string, body: string, version: number): string {
  return `## ${name}\n${LDA_PROMPT_NAME_PROPERTY}:: ${name}\n${BUILTIN_MARKER_PROPERTY}:: ${version}\n${body}`;
}

/**
 * Parses a version value, falling back to 0 for legacy/invalid markers.
 */
export function parseVersionValue(value: unknown): number {
  const parsed = parseInt(String(value), 10);
  return isNaN(parsed) ? 0 : parsed;
}

/**
 * Parses a built-in marker property value. Legacy boolean markers count as version 0.
 */
export function parseMarkerVersionValue(propVal: unknown): number {
  if (propVal === true || propVal === "true") {
    return 0; // Legacy boolean marker
  }
  return parseVersionValue(propVal);
}

/**
 * Insert options that chain a first child below its parent and later siblings after it.
 */
function childInsertOptions(isFirst: boolean): { sibling?: boolean; before?: boolean } {
  return isFirst ? { sibling: false } : { sibling: true, before: false };
}

/**
 * Minimal page shape this service relies on.
 */
interface PageHandle {
  name?: string;
}

// Parse the texts dynamically
const BUILTIN_PROMPTS: BuiltinPrompt[] = builtInPrompts.map((config) => {
  const parsed = parseSubtree(config.text);
  return {
    name: config.name,
    version: config.version,
    content: builtinBlock(config.name, parsed.content, config.version),
    children: parsed.children.length > 0 ? parsed.children : undefined,
  };
});

export class InitDataService {
  constructor(
    private logseqApi: LogseqApi,
    private settings: ISettingsPort,
  ) {}

  async initialize() {
    console.log("[InitDataService] Waiting 20s for Logseq to settle before initializing data...");
    await new Promise((resolve) => setTimeout(resolve, 1000));

    console.log("[InitDataService] Initializing plugin data...");

    // 1. Get Storage Root from settings
    const storageRoot = this.settings.get("storageRoot", "logseq-doc-agent");

    await this.ensureStoragePages(storageRoot);
  }

  /**
   * Ensures the storage root page and its subpages exist and syncs their default content.
   */
  private async ensureStoragePages(storageRoot: string) {
    // 2. Ensure Root Page (Content managed by syncRootPage)
    const { isNew } = await this.ensurePage(storageRoot);

    if (isNew) {
      await this.logseqApi.UI.showMsg(`Storage root page '${storageRoot}' created.`, "info");
    }

    await this.syncRootPage(storageRoot);

    // 3. Ensure Subpages
    await this.ensureSubpages(storageRoot);
  }

  /**
   * Ensures the chatlogs/prompts/agents/skills subpages and syncs their defaults.
   */
  private async ensureSubpages(storageRoot: string) {
    await this.ensureSubpage(storageRoot, "chatlogs", "Storage for chat logs.");
    const promptsResult = await this.ensureSubpage(
      storageRoot,
      "prompts",
      "Storage for user-defined and built-in prompts.",
    );
    const agentsResult = await this.ensureSubpage(
      storageRoot,
      "agents",
      "Storage for built-in and user-defined agent definitions.",
    );
    const skillsResult = await this.ensureSubpage(
      storageRoot,
      "skills",
      "Storage for skill definitions.",
    );

    // 4. Always sync built-in prompts (upsert on every init)
    if (promptsResult.page?.name) {
      await this.syncBuiltinPrompts(promptsResult.page.name);
    }

    // 5. Populate other defaults only if page is new
    if (skillsResult.isNew && skillsResult.page?.name) {
      await this.populateDefaultSkills(skillsResult.page.name);
    }

    // temporary disabled - need a better source definition concept
    // if (agentsResult.isNew && agentsResult.page) {
    //     await this.populateDefaultAgents(agentsResult.page.name);
    // }
  }

  /**
   * Ensures a `<storageRoot>/<sub>` page exists, adding the description block on creation.
   */
  private async ensureSubpage(root: string, sub: string, description: string) {
    const fullName = `${root}/${sub}`;
    const result = await this.ensurePage(fullName);
    if (result.isNew) {
      await this.logseqApi.appendBlockInPage(fullName, description);
    }
    return result;
  }

  private async ensurePage(name: string): Promise<{ page: PageHandle | null; isNew: boolean }> {
    let page: PageHandle | null = await this.logseqApi.getPage(name);
    if (!page) {
      console.log(`[InitDataService] Page '${name}' not found. Creating...`);
      page = await this.logseqApi.createPage(
        name,
        {},
        { createFirstBlock: false, redirect: false },
      );
      return { page, isNew: true };
    } else {
      console.log(`[InitDataService] Page '${name}' found.`);
      return { page, isNew: false };
    }
  }

  private async syncRootPage(pageName: string) {
    if (!pageName) return;

    console.log("[InitDataService] Syncing root page content...");

    const existingBlocks = await this.logseqApi.getPageBlocksTree(pageName);
    const currentVersion = this.findCurrentRootVersion(existingBlocks);

    if (ROOT_PAGE_CONFIG.version <= currentVersion) {
      console.log(`[InitDataService] Root page content is up to date (version ${currentVersion})`);
      return;
    }

    console.log(
      `[InitDataService] Updating root page content to version ${ROOT_PAGE_CONFIG.version} (was ${currentVersion})`,
    );

    // Delete existing blocks to cleanly insert the new subtree
    await this.deleteRootBlocks(existingBlocks);
    await this.writeRootPageContent(pageName);
  }

  /**
   * Reads the current root page version from the page's first block.
   */
  private findCurrentRootVersion(existingBlocks: BlockEntity[]): number {
    const firstBlock = existingBlocks[0];
    if (!firstBlock) return 0;
    return this.readRootVersion(firstBlock);
  }

  /**
   * Reads the root version from a block's properties, falling back to its content.
   * Logseq maps simple property keys to lower-kebab-case in the parsed properties object.
   */
  private readRootVersion(firstBlock: BlockEntity): number {
    const parsedProps = firstBlock.properties || {};
    const versionProp =
      parsedProps["logseq-doc-agent.root-version"] || parsedProps["logseqDocAgent.rootVersion"];
    if (versionProp !== undefined) {
      return parseVersionValue(versionProp);
    }
    return this.readVersionFromContent(firstBlock);
  }

  /**
   * Reads the root version embedded in a block's content string.
   */
  private readVersionFromContent(firstBlock: BlockEntity): number {
    if (!firstBlock.content) return 0;
    const match = firstBlock.content.match(/logseq-doc-agent\.root-version::\s*(\d+)/);
    return match?.[1] ? parseInt(match[1], 10) : 0;
  }

  private async deleteRootBlocks(blocks: BlockEntity[]) {
    for (const block of blocks) {
      await this.deleteBlockSafe(block.uuid, "root page block");
    }
  }

  /**
   * Writes the current root page subtree, tagged with the config version.
   */
  private async writeRootPageContent(pageName: string) {
    const parsed = parseSubtree(ROOT_PAGE_CONFIG.text);

    // Insert parent block with version tag
    const parentContent = `${parsed.content}\nlogseq-doc-agent.root-version:: ${ROOT_PAGE_CONFIG.version}`;
    const newBlock = await this.logseqApi.appendBlockInPage(pageName, parentContent);

    // Insert children blocks
    if (newBlock?.uuid && parsed.children && parsed.children.length > 0) {
      await this.createChildren(newBlock.uuid, parsed.children);
    }
  }

  /**
   * Upserts all built-in prompts on the prompts page.
   * - Existing blocks (identified by matching prompt name) are updated in place.
   * - Missing prompts are appended.
   * - Children are deleted and re-created to ensure they match the current version.
   * - A notice block is placed/updated at the top.
   */
  private async syncBuiltinPrompts(pageName: string) {
    if (!pageName) return;

    console.log("[InitDataService] Syncing built-in prompts...");

    const existingBlocks = await this.logseqApi.getPageBlocksTree(pageName);

    // 1. Ensure notice block
    await this.ensureNoticeBlock(pageName, existingBlocks);

    // 2. Upsert each built-in prompt
    for (const prompt of BUILTIN_PROMPTS) {
      await this.upsertBuiltinPrompt(pageName, existingBlocks, prompt);
    }
  }

  /**
   * Updates a built-in prompt in place when a newer version exists, or appends it.
   */
  private async upsertBuiltinPrompt(
    pageName: string,
    existingBlocks: BlockEntity[],
    prompt: BuiltinPrompt,
  ) {
    const existingBlock = this.findBlockByPromptName(existingBlocks, prompt.name);

    if (existingBlock?.uuid) {
      await this.updateBuiltinPrompt(existingBlock, prompt);
    } else {
      await this.createBuiltinPrompt(pageName, prompt);
    }
  }

  /**
   * Updates an existing built-in prompt block when its version is outdated.
   */
  private async updateBuiltinPrompt(existingBlock: BlockEntity, prompt: BuiltinPrompt) {
    const existingVersion = this.findMarkerVersion(existingBlock);

    if (prompt.version <= existingVersion) {
      console.log(
        `[InitDataService] Built-in prompt '${prompt.name}' is up to date (version ${existingVersion})`,
      );
      return;
    }

    // Update parent in place
    console.log(
      `[InitDataService] Updating built-in prompt '${prompt.name}' to version ${prompt.version} (was ${existingVersion})`,
    );
    await this.logseqApi.updateBlock(existingBlock.uuid, prompt.content);

    // Sync children
    await this.syncChildren(existingBlock.uuid, prompt.children || []);
  }

  /**
   * Appends a missing built-in prompt as a new block on the prompts page.
   */
  private async createBuiltinPrompt(pageName: string, prompt: BuiltinPrompt) {
    console.log(`[InitDataService] Creating built-in prompt '${prompt.name}'`);
    const newBlock = await this.logseqApi.appendBlockInPage(pageName, prompt.content);

    // Create children
    if (newBlock?.uuid && prompt.children) {
      await this.createChildren(newBlock.uuid, prompt.children);
    }
  }

  /**
   * Determines the existing built-in version of a prompt block.
   * Logseq maps simple property keys to lower-kebab-case in the parsed properties object.
   */
  private findMarkerVersion(existingBlock: BlockEntity): number {
    const parsedProps = existingBlock.properties || {};
    const propVal =
      parsedProps[BUILTIN_MARKER_PROPERTY] || parsedProps[BUILTIN_MARKER_PROPERTY.toLowerCase()];
    if (propVal !== undefined) {
      return parseMarkerVersionValue(propVal);
    }
    return this.readMarkerVersionFromContent(existingBlock);
  }

  /**
   * Reads the built-in marker version embedded in a block's content string.
   */
  private readMarkerVersionFromContent(existingBlock: BlockEntity): number {
    if (!existingBlock.content) return 0;
    const match = existingBlock.content.match(new RegExp(`${BUILTIN_MARKER_PROPERTY}::\\s*(\\d+)`));
    return match?.[1] ? parseInt(match[1], 10) : 0;
  }

  /**
   * Syncs children of an existing block: deletes old children and re-creates them.
   * This ensures the children always match the current built-in prompt version.
   */
  private async syncChildren(parentUuid: string, children: ParsedBlock[]) {
    await this.deleteExistingChildren(parentUuid);
    await this.createChildren(parentUuid, children);
  }

  /**
   * Deletes all existing children of a block.
   * Built-in prompts shouldn't have user edits.
   */
  private async deleteExistingChildren(parentUuid: string) {
    // Get the full block with children to find existing child UUIDs
    const parentBlock = await this.logseqApi.getBlock(parentUuid, { includeChildren: true });
    const existingChildren = parentBlock?.children ?? [];

    for (const child of existingChildren) {
      await this.deleteChildBlock(child);
    }
  }

  /**
   * Deletes a child block. Logseq may deliver children as entities or as `['uuid', <uuid>]` tuples.
   */
  private async deleteChildBlock(child: BlockEntity | BlockUUIDTuple) {
    const uuid = Array.isArray(child) ? child[1] : child.uuid;
    await this.deleteBlockSafe(uuid, "child block");
  }

  private async deleteBlockSafe(uuid: string | null | undefined, label: string) {
    if (!uuid) return;
    try {
      await this.logseqApi.deleteBlock(uuid);
    } catch (e) {
      console.warn(`[InitDataService] Failed to delete ${label} ${uuid}:`, e);
    }
  }

  /**
   * Creates child blocks under a parent block, in order. Supports nested children.
   */
  private async createChildren(parentUuid: string, children: ParsedBlock[]) {
    let lastBlockUuid = parentUuid;
    let isFirst = true;

    for (const child of children) {
      const childBlockUuid = await this.insertChildBlock(lastBlockUuid, child, isFirst);
      if (!childBlockUuid) continue;

      lastBlockUuid = childBlockUuid;
      isFirst = false;

      if (child.children && child.children.length > 0) {
        await this.createChildren(childBlockUuid, child.children);
      }
    }
  }

  /**
   * Inserts a single child block, returning its UUID or null when the insert failed.
   */
  private async insertChildBlock(
    lastBlockUuid: string,
    child: ParsedBlock,
    isFirst: boolean,
  ): Promise<string | null> {
    try {
      const childBlock = await this.logseqApi.insertBlock(
        lastBlockUuid,
        child.content,
        childInsertOptions(isFirst),
      );
      return childBlock?.uuid ?? null;
    } catch (e) {
      console.error(`[InitDataService] Failed to insert child block:`, e);
      return null;
    }
  }

  /**
   * Ensures the notice block exists at the top of the prompts page.
   */
  private async ensureNoticeBlock(pageName: string, existingBlocks: BlockEntity[]) {
    const noticeContent = `${PROMPTS_NOTICE}\n${NOTICE_MARKER_PROPERTY}:: true`;

    const existingNotice = existingBlocks.find((b) =>
      (b.content || "").includes(NOTICE_MARKER_PROPERTY),
    );

    if (existingNotice?.uuid) {
      // Update existing notice
      await this.logseqApi.updateBlock(existingNotice.uuid, noticeContent);
      return;
    }
    await this.insertNoticeBlock(pageName, existingBlocks, noticeContent);
  }

  /**
   * Inserts the notice block after the page description, or appends it on an empty page.
   */
  private async insertNoticeBlock(
    pageName: string,
    existingBlocks: BlockEntity[],
    noticeContent: string,
  ) {
    const firstBlock = existingBlocks[0];
    if (firstBlock?.uuid) {
      // Insert after the first block (which should be the page description)
      await this.logseqApi.insertBlock(firstBlock.uuid, noticeContent, {
        before: false,
        sibling: true,
      });
      return;
    }
    // Page is empty, just append
    await this.logseqApi.appendBlockInPage(pageName, noticeContent);
  }

  /**
   * Finds a block on the page that matches a given prompt name property.
   */
  private findBlockByPromptName(blocks: BlockEntity[], promptName: string): BlockEntity | null {
    for (const block of blocks) {
      if (this.matchesPromptName(block, promptName)) {
        return block;
      }
    }
    return null;
  }

  /**
   * True when a block's content or properties reference the given prompt name.
   */
  private matchesPromptName(block: BlockEntity, promptName: string): boolean {
    // Check if block has the prompt name property with the matching value
    if ((block.content || "").includes(`${LDA_PROMPT_NAME_PROPERTY}:: ${promptName}`)) {
      return true;
    }
    return this.hasPromptNameProperty(block, promptName);
  }

  /**
   * True when a block's parsed properties carry the given prompt name.
   */
  private hasPromptNameProperty(block: BlockEntity, promptName: string): boolean {
    // Logseq may parse the property into the properties object
    if (!block.properties) return false;
    const nameProp =
      block.properties[LDA_PROMPT_NAME_PROPERTY] ||
      block.properties["logseqDocAgent.prompt.name"];
    return nameProp === promptName;
  }

  private async populateDefaultSkills(pageName: string) {
    if (!pageName) return;

    console.log("[InitDataService] Populating default skills...");
    await this.logseqApi.appendBlockInPage(
      pageName,
      `Base Skill\nlogseq-doc-agent.skill:: base\nlogseq-doc-agent.skill.description:: Foundation skill with basic capabilities.`,
    );
  }

  async migrateStorageRoot(oldRoot: string, newRoot: string) {
    if (!oldRoot || !newRoot || oldRoot === newRoot) return;

    console.log(`[InitDataService] Migrating storage from '${oldRoot}' to '${newRoot}'`);

    await this.renameStoragePageIfFound(oldRoot, newRoot);
  }

  /**
   * Renames the storage page when it exists; initializes the new structure otherwise.
   */
  private async renameStoragePageIfFound(oldRoot: string, newRoot: string) {
    const oldPage = await this.logseqApi.getPage(oldRoot);
    if (!oldPage) {
      console.log(
        `[InitDataService] Old storage page '${oldRoot}' not found. Initializing new structure.`,
      );
      await this.initialize();
      return;
    }

    await this.logseqApi.UI.showMsg(
      `Renaming storage page from '${oldRoot}' to '${newRoot}'`,
      "info",
    );
    await this.logseqApi.renamePage(oldRoot, newRoot);
  }
}
