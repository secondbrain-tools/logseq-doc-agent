import type { IChatlogRepository } from "../../application/ports/chatlog-repository";
import type { IAsyncStorage, LogseqApi } from "../../application/ports/logseq-ports";
import type { Message } from "../../domain/chat/types";
import type { ChatlogMetadata, ChatlogEntry } from "../../domain/chatlog/types";
import { CHATLOG_PROPERTIES } from "../../domain/chatlog/types";
import { LOGSEQ_PROPERTY_START_REGEX } from "../../domain/logseq/properties";
import type { BlockEntity } from "@logseq/libs/dist/LSPlugin.user";

/** Minimal property bag shape for case-variant key lookups */
type ChatlogProperties = Record<string, string | undefined>;

/** Minimal shape of a simple-query result row (block or page) */
interface ChatlogQueryResult {
  originalName?: string;
  name?: string;
  "original-name"?: string;
  page?: {
    originalName?: string;
    name?: string;
    "original-name"?: string;
  };
}

/** Minimal page shape needed to build chatlog metadata */
interface ChatlogPageLike {
  createdAt?: string | number | Date;
  updatedAt?: string | number | Date;
  properties?: ChatlogProperties;
}

const MESSAGE_ROLES = ["user", "assistant", "system", "tool"];

/**
 * Get a property value by key, trying the dash/underscore key variants Logseq uses
 */
function getPageProp(obj: ChatlogProperties | undefined, key: string): string | undefined {
  if (!obj) return undefined;
  return obj[key] || obj[key.replace(/\./g, "-")] || obj[key.replace(/\./g, "_")];
}

/**
 * ISO timestamp of the given value, or the current time when it is falsy
 */
function toIsoTimestamp(value: string | number | Date | undefined): string {
  return value ? new Date(value).toISOString() : new Date().toISOString();
}

/**
 * First truthy string among the candidates, or null
 */
function firstNonEmpty(...values: Array<string | undefined>): string | null {
  for (const value of values) {
    if (value) return value;
  }
  return null;
}

/**
 * Logseq implementation of ChatlogRepository
 */
export class LogseqChatlogRepository implements IChatlogRepository {
  constructor(
    private logseqApi: LogseqApi,
    private getStorageRoot: () => string,
  ) {}

  /**
   * Get the chatlogs parent page path
   */
  private getChatlogsPath(): string {
    return `${this.getStorageRoot()}/chatlogs`;
  }

  /**
   * Generate a unique ID for a new chatlog
   */
  generateId(): string {
    const now = new Date();
    const dateStr = now.toISOString().slice(0, 10); // YYYY-MM-DD
    const randomPart = Math.random().toString(36).substring(2, 8);
    return `${dateStr}-${randomPart}`;
  }

  /**
   * Find a chatlog page by its ID property
   * Returns the page name if found, null otherwise
   */
  private async findPageById(id: string): Promise<string | null> {
    // Use simple query which the user confirmed works: {{query (property :lda.chatlog.id "ID")}}
    const query = `(property :${CHATLOG_PROPERTIES.ID} "${id}")`;

    try {
      const results = await this.logseqApi.q(query);

      if (results && results.length > 0) {
        const result = results[0];

        // Result from simple query might be a block (pre-block) or a page
        // If it's a block, it has a 'page' property with metadata
        if (result.page) {
          const foundName = result.page.originalName || result.page.name || null;
          return foundName;
        }

        // Otherwise try direct properties (if it really is a page)
        const foundName = result.originalName || result.name || null;
        return foundName;
      } else {
      }
    } catch (error) {
      console.error("[LogseqChatlogRepository] Error finding page by ID:", error);
    }
    return null;
  }

  /**
   * Save a new chatlog or update an existing one
   * Messages are stored as JSON in FileStorage, page contains metadata + clickable link
   */
  async saveChatlog(
    id: string,
    title: string,
    messages: Message[],
    model: string,
    provider: string,
  ): Promise<void> {
    // First, try to find existing page by ID property
    const pageName = await this.findPageById(id);
    const desiredPageName = `${this.getChatlogsPath()}/${title}`;

    // Save messages to JSON file
    const jsonFilePath = `chatlogs/${id}.json`;
    await this.persistChatlogJson(jsonFilePath, {
      id,
      title,
      model,
      provider,
      messages,
      updated: new Date().toISOString(),
    });

    // Create or update page with metadata and clickable link
    const resolvedPageName = await this.resolveChatlogPage(id, pageName, desiredPageName);
    await this.updatePageProperties(resolvedPageName, model, provider);

    // Add/update the clickable link block (first block after properties)
    const linkContent = `📁 [[../assets/storages/logseq-doc-agent/${jsonFilePath}][View chatlog data (${messages.length} messages)]]`;
    await this.updateChatlogLinkBlock(resolvedPageName, linkContent);
  }

  /**
   * Save the chatlog JSON to graph storage (preferred) or plugin storage
   */
  private async persistChatlogJson(jsonFilePath: string, jsonData: unknown): Promise<void> {
    // Prefer graph-specific storage (Assets), fallback to global plugin storage
    const storage = this.logseqApi.getGraphStorage?.() || this.logseqApi.getPluginStorage?.();

    if (!storage) {
      console.warn(
        "[LogseqChatlogRepository] Storage not available, chatlog data will not be persisted to file",
      );
      return;
    }

    try {
      await storage.setItem(jsonFilePath, JSON.stringify(jsonData, null, 2));
      console.log(`[LogseqChatlogRepository] Saved chatlog JSON to ${jsonFilePath}`);
    } catch (e) {
      console.error("[LogseqChatlogRepository] Error saving JSON file:", e);
    }
  }

  /**
   * Create the chatlog page when missing, rename it when the title changed
   */
  private async resolveChatlogPage(
    id: string,
    pageName: string | null,
    desiredPageName: string,
  ): Promise<string> {
    if (!pageName) {
      console.log("[LogseqChatlogRepository] Creating new page for chatlog");
      await this.logseqApi.createPage(
        desiredPageName,
        {
          [CHATLOG_PROPERTIES.ID]: id,
        },
        { createFirstBlock: false, redirect: false },
      );
      return desiredPageName;
    }

    if (pageName !== desiredPageName) {
      console.log(
        `[LogseqChatlogRepository] Renaming chatlog page from "${pageName}" to "${desiredPageName}"`,
      );
      await this.logseqApi.renamePage(pageName, desiredPageName, { silent: true });
      return desiredPageName;
    }

    return pageName;
  }

  /**
   * Update the page properties for model/provider/updated timestamp
   */
  private async updatePageProperties(
    pageName: string,
    model: string,
    provider: string,
  ): Promise<void> {
    try {
      await this.logseqApi.upsertPageProperty(
        pageName,
        CHATLOG_PROPERTIES.UPDATED,
        new Date().toISOString(),
      );
      await this.logseqApi.upsertPageProperty(pageName, CHATLOG_PROPERTIES.MODEL, model);
      await this.logseqApi.upsertPageProperty(pageName, CHATLOG_PROPERTIES.PROVIDER, provider);
    } catch (e) {
      console.error("[LogseqChatlogRepository] Error updating page properties:", e);
    }
  }

  /**
   * Update the existing link block, or append a new one
   */
  private async updateChatlogLinkBlock(pageName: string, linkContent: string): Promise<void> {
    const existingBlocks = await this.logseqApi.getPageBlocksTree(pageName);

    // Find or create a block with the link
    for (const block of existingBlocks) {
      if (block.content?.includes("View chatlog data") || block.content?.includes("📁")) {
        await this.logseqApi.updateBlock(block.uuid, linkContent);
        return;
      }
    }

    await this.logseqApi.appendBlockInPage(pageName, linkContent);
  }

  /**
   * Load a chatlog by ID
   * Loads messages from JSON file, with fallback to block parsing for legacy chatlogs
   */
  async loadChatlog(id: string): Promise<ChatlogEntry | null> {
    const pageName = await this.findPageById(id);

    if (!pageName) {
      return null;
    }

    const page = await this.logseqApi.getPage(pageName);
    if (!page) {
      return null;
    }

    // Extract title from page name (remove the chatlogs/ prefix)
    const title = pageName.replace(`${this.getChatlogsPath()}/`, "");

    const messages = await this.loadChatlogMessages(id, pageName);
    return { metadata: this.buildChatlogMetadata(id, title, page, messages), messages };
  }

  /**
   * Load messages from the JSON file, falling back to legacy block parsing
   */
  private async loadChatlogMessages(id: string, pageName: string): Promise<Message[]> {
    const messages = await this.loadMessagesFromJson(`chatlogs/${id}.json`);
    if (messages.length > 0) {
      return messages;
    }

    // Fallback to block parsing if no JSON file found (legacy chatlogs)
    console.log("[LogseqChatlogRepository] Falling back to block parsing for legacy chatlog");
    const blocks = await this.logseqApi.getPageBlocksTree(pageName);
    return this.parseBlocksToMessages(blocks);
  }

  /**
   * Read messages from the JSON file, trying graph storage first, then plugin storage
   */
  private async loadMessagesFromJson(jsonFilePath: string): Promise<Message[]> {
    const storages = [
      this.logseqApi.getGraphStorage?.(),
      this.logseqApi.getPluginStorage?.(),
    ].filter(Boolean);

    for (const storage of storages) {
      if (!storage) continue;
      const messages = await this.readMessagesFromStorage(storage, jsonFilePath);
      if (messages) return messages;
    }
    return [];
  }

  /**
   * Read and parse the chatlog JSON from one storage; null when the file is missing or invalid
   */
  private async readMessagesFromStorage(
    storage: IAsyncStorage,
    jsonFilePath: string,
  ): Promise<Message[] | null> {
    try {
      const jsonContent = await storage.getItem(jsonFilePath);
      if (!jsonContent) {
        return null;
      }

      const jsonData = JSON.parse(jsonContent);
      const messages: Message[] = jsonData.messages || [];
      console.log(`[LogseqChatlogRepository] Loaded ${messages.length} messages from JSON file`);
      return messages;
    } catch (e) {
      console.error("[LogseqChatlogRepository] Error loading JSON file:", e);
      return null;
    }
  }

  /**
   * Build chatlog metadata from a loaded page
   */
  private buildChatlogMetadata(
    id: string,
    title: string,
    page: ChatlogPageLike,
    messages: Message[],
  ): ChatlogMetadata {
    const props = page.properties || {};

    return {
      id,
      title,
      created: toIsoTimestamp(page.createdAt),
      updated: getPageProp(props, CHATLOG_PROPERTIES.UPDATED) || toIsoTimestamp(page.updatedAt),
      model: page.properties?.[CHATLOG_PROPERTIES.MODEL],
      provider: page.properties?.[CHATLOG_PROPERTIES.PROVIDER],
      messageCount: messages.length,
    };
  }

  /**
   * List all chatlogs with metadata
   */
  async listChatlogs(): Promise<ChatlogMetadata[]> {
    // Query for all pages with the chatlog ID property
    const query = `(property :${CHATLOG_PROPERTIES.ID})`;

    try {
      const results = await this.logseqApi.q(query);
      const chatlogs = await this.collectChatlogMetadata(results);

      // Sort by updated date, newest first
      chatlogs.sort((a, b) => new Date(b.updated).getTime() - new Date(a.updated).getTime());

      return chatlogs;
    } catch (error) {
      console.error("[LogseqChatlogRepository] Error listing chatlogs:", error);
      return [];
    }
  }

  /**
   * Build metadata for every query result page, skipping unusable rows
   */
  private async collectChatlogMetadata(results: ChatlogQueryResult[]): Promise<ChatlogMetadata[]> {
    const chatlogs: ChatlogMetadata[] = [];

    for (const result of results) {
      const pageName = result ? this.chatlogPageNameFromResult(result) : null;
      if (!pageName) continue;
      await this.appendChatlogMetadata(chatlogs, pageName);
    }

    return chatlogs;
  }

  /**
   * Resolve the page name from a query result row (block rows carry page metadata)
   */
  private chatlogPageNameFromResult(result: ChatlogQueryResult): string | null {
    if (result.page) {
      return firstNonEmpty(result.page.originalName, result.page.name, result.page["original-name"]);
    }
    return firstNonEmpty(result.originalName, result.name, result["original-name"]);
  }

  /**
   * Fetch and append metadata for one chatlog page, logging per-page errors
   */
  private async appendChatlogMetadata(
    chatlogs: ChatlogMetadata[],
    pageName: string,
  ): Promise<void> {
    try {
      const metadata = await this.buildChatlogMetadataFromPage(pageName);
      if (metadata) {
        chatlogs.push(metadata);
      }
    } catch (e) {
      console.error(`[LogseqChatlogRepository] Error processing chatlog page ${pageName}:`, e);
    }
  }

  /**
   * Fetch the full page and block count for a chatlog page
   */
  private async buildChatlogMetadataFromPage(pageName: string): Promise<ChatlogMetadata | null> {
    const page = await this.logseqApi.getPage(pageName);
    if (!page) return null;

    const blocks = await this.logseqApi.getPageBlocksTree(pageName);
    return this.chatlogMetadataFromPage(pageName, page, blocks.length);
  }

  /**
   * Assemble chatlog metadata from a fetched page
   */
  private chatlogMetadataFromPage(
    pageName: string,
    page: ChatlogPageLike,
    messageCount: number,
  ): ChatlogMetadata {
    const props = page.properties || {};

    return {
      id: getPageProp(props, CHATLOG_PROPERTIES.ID) || pageName,
      title: pageName.split("/").pop() || pageName,
      created: toIsoTimestamp(page.createdAt),
      updated: getPageProp(props, CHATLOG_PROPERTIES.UPDATED) || toIsoTimestamp(page.updatedAt),
      model: getPageProp(props, CHATLOG_PROPERTIES.MODEL),
      provider: getPageProp(props, CHATLOG_PROPERTIES.PROVIDER),
      messageCount,
    };
  }

  /**
   * Delete a chatlog by ID
   */
  async deleteChatlog(id: string): Promise<void> {
    const pageName = await this.findPageById(id);
    if (pageName) {
      await this.logseqApi.deletePage(pageName);
    }
  }

  // --- Helpers ---

  /**
   * Count total messages in nested block structure
   */
  private countNestedBlocks(blocks: BlockEntity[]): number {
    if (!blocks || blocks.length === 0) return 0;

    let count = 0;
    for (const block of blocks) {
      count++;
      if (block.children && Array.isArray(block.children)) {
        count += this.countNestedBlocks(block.children as BlockEntity[]);
      }
    }
    return count;
  }

  /**
   * Find the deepest block's UUID in the tree (last message in conversation)
   */
  private findDeepestBlockUuid(blocks: BlockEntity[]): string | null {
    if (!blocks || blocks.length === 0) return null;

    const lastBlock = blocks[blocks.length - 1];
    if (lastBlock.children && Array.isArray(lastBlock.children) && lastBlock.children.length > 0) {
      return this.findDeepestBlockUuid(lastBlock.children as BlockEntity[]);
    }
    return lastBlock.uuid;
  }

  /**
   * Escape content for Logseq markdown compatibility
   * - Replace markdown "-" list markers with "*" (Logseq uses "-" for outliner)
   */
  private escapeForLogseq(content: string): string {
    // Replace lines starting with optional whitespace + "-" with "*"
    return content.replace(/^(\s*)-\s/gm, "$1* ");
  }

  /**
   * Format a message as a block with properties
   */
  private formatMessageBlock(msg: Message, model?: string): string {
    const timestamp = new Date().toISOString();
    let block = `${CHATLOG_PROPERTIES.ROLE}:: ${msg.role}\n`;
    block += `${CHATLOG_PROPERTIES.TIMESTAMP}:: ${timestamp}\n`;

    if (msg.role === "assistant" && model) {
      block += `${CHATLOG_PROPERTIES.MODEL}:: ${model}\n`;
    }

    if (msg.parts && msg.parts.length > 0) {
      try {
        const partsJson = JSON.stringify(msg.parts);
        block += `${CHATLOG_PROPERTIES.PARTS}:: ${partsJson}\n`;
      } catch (e) {
        console.warn("[LogseqChatlogRepository] Error stringifying parts:", e);
      }
    }

    // Escape content for Logseq compatibility
    block += this.escapeForLogseq(msg.content);
    return block;
  }

  /**
   * Parse block entities to Message objects
   */
  private parseBlocksToMessages(blocks: BlockEntity[] | undefined): Message[] {
    const messages: Message[] = [];
    if (blocks) {
      this.collectBlockMessages(blocks, messages);
    }
    return messages;
  }

  /**
   * Walk the block tree, collecting message blocks into the output array
   */
  private collectBlockMessages(blocks: BlockEntity[], messages: Message[]): void {
    for (const block of blocks) {
      const message = this.messageFromBlock(block);
      if (message) {
        messages.push(message);
      }

      // Process children
      if (block.children) {
        this.collectBlockMessages(block.children as BlockEntity[], messages);
      }
    }
  }

  /**
   * Build a Message from one block; null when the block is not a message
   */
  private messageFromBlock(block: BlockEntity): Message | null {
    if (!block.content) {
      return null;
    }

    const role = this.extractMessageRole(block.content);
    if (!role) {
      return null;
    }

    return this.buildMessage(block.uuid, block.content, role);
  }

  /**
   * Extract and validate the message role property
   */
  private extractMessageRole(content: string): Message["role"] | null {
    const role = this.extractProperty(content, CHATLOG_PROPERTIES.ROLE);
    return role && MESSAGE_ROLES.includes(role) ? (role as Message["role"]) : null;
  }

  /**
   * Assemble the message object, extracting content and parts
   */
  private buildMessage(uuid: string, rawContent: string, role: Message["role"]): Message {
    const message: Message = {
      id: uuid || Date.now().toString(),
      role,
      // For tool messages, content might be empty if it only has parts, but we strictly require content string in Message type
      content: this.messageContent(rawContent, role),
    };

    // Extract parts if available
    const partsJson = this.extractProperty(rawContent, CHATLOG_PROPERTIES.PARTS);
    if (partsJson) {
      message.parts = this.parseMessageParts(partsJson);
    }

    return message;
  }

  /**
   * Extract message content, defaulting to empty string for tool messages
   */
  private messageContent(rawContent: string, role: Message["role"]): string {
    const content = this.extractContent(rawContent);
    if (!content && role === "tool") {
      return "";
    }
    return content;
  }

  /**
   * Parse the message parts JSON property; undefined on invalid JSON
   */
  private parseMessageParts(partsJson: string): Message["parts"] {
    try {
      return JSON.parse(partsJson);
    } catch (e) {
      console.warn("[LogseqChatlogRepository] Error parsing parts JSON:", e);
      return undefined;
    }
  }

  /**
   * Extract a property value from block content
   */
  private extractProperty(content: string, propertyName: string): string | null {
    const pattern = new RegExp(`${propertyName}::\\s*(.+)`);
    const match = content.match(pattern);
    return match ? match[1].trim() : null;
  }

  /**
   * Extract message content (non-property lines)
   */
  private extractContent(blockContent: string): string {
    const lines = blockContent.split("\n");
    const contentLines = lines.filter((line) => {
      const trimmed = line.trim();
      return trimmed && !LOGSEQ_PROPERTY_START_REGEX.test(trimmed);
    });
    return contentLines.join("\n");
  }
}
