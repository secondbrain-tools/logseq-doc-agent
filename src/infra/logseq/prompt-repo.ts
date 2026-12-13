import type { Prompt, FeedbackPrompt } from "../../domain/logseq";
import type { ChatPrompt } from "../../domain/chat/prompt";
import type { PromptRepository } from "../../application/ports/prompt-repo";
import type { LogseqApi } from "../../application/ports/logseq-ports";
import {
  LDA_PROMPT_NAME_PROPERTY,
  LDA_PROMPT_NAME_PROPERTY_CAMEL,
  LOGSEQ_PROPERTY_REGEX,
} from "../../domain/logseq/properties";

/** Minimal property bag shape on prompt blocks */
type PromptProperties = Record<string, string | undefined>;

/** Minimal shape of a prompt child block (recursive subtree) */
interface PromptChildLike {
  content?: string;
  children?: PromptChildLike[];
}

/** Minimal shape of a prompt block fetched with children */
interface PromptBlockLike {
  uuid?: string;
  id?: string | number;
  content?: string;
  properties?: PromptProperties;
  children?: unknown[];
}

/** Minimal shape of a simple-query result row for prompts */
interface PromptQueryResult extends PromptBlockLike {
  page?: { name?: string; "original-name"?: string };
}

export class LogseqPromptRepository implements PromptRepository {
  constructor(private logseqApi: LogseqApi) {}

  async getFeedbackPrompts(): Promise<FeedbackPrompt[]> {
    const blocks = await this.logseqApi.queryBlocks("(property :doc-agent-feedback-prompt)");

    if (!blocks || !Array.isArray(blocks)) {
      return [];
    }

    return blocks.map((block) => ({
      id: block.uuid,
      content: block.content,
      type: "feedback",
    }));
  }

  async getChatPrompts(): Promise<ChatPrompt[]> {
    const blocks = await this.logseqApi.q(`(property ${LDA_PROMPT_NAME_PROPERTY})`);

    if (!Array.isArray(blocks)) {
      return [];
    }

    const prompts: ChatPrompt[] = [];

    for (const block of blocks) {
      const prompt = await this.tryBuildChatPrompt(block);
      if (prompt) {
        prompts.push(prompt);
      }
    }

    return prompts;
  }

  /**
   * Build one chat prompt, logging and skipping blocks that fail to parse
   */
  private async tryBuildChatPrompt(block: PromptQueryResult): Promise<ChatPrompt | null> {
    try {
      // block.id is the numeric fallback; ChatPrompt.id carries the string uuid contract
      const uuid = (block.uuid || block.id) as string;
      if (!uuid) return null;

      return await this.buildChatPrompt(block, uuid);
    } catch (e) {
      console.error("[LogseqPromptRepository] Error parsing prompt block", block, e);
      return null;
    }
  }

  /**
   * Fetch the full block and assemble the ChatPrompt; null when it has no prompt name
   */
  private async buildChatPrompt(
    block: PromptQueryResult,
    uuid: string,
  ): Promise<ChatPrompt | null> {
    const fullBlock = (await this.logseqApi.getBlock(uuid, { includeChildren: true })) || block;

    const name = this.resolvePromptName(fullBlock);
    if (!name) return null;

    const content = await this.extractPrompt(fullBlock);
    const pageName = this.chatPromptPageName(block);

    return {
      id: uuid,
      name,
      content,
      pageName,
      isBase: name === "system",
    };
  }

  /**
   * Resolve the prompt name from properties, falling back to embedded content properties
   */
  private resolvePromptName(block: PromptBlockLike): string {
    return this.promptNameFromProperties(block) || this.promptNameFromContent(block);
  }

  private promptNameFromProperties(block: PromptBlockLike): string {
    const properties = block.properties || {};
    return properties[LDA_PROMPT_NAME_PROPERTY] || properties[LDA_PROMPT_NAME_PROPERTY_CAMEL] || "";
  }

  private promptNameFromContent(block: PromptBlockLike): string {
    if (!block.content) return "";
    return (
      this.extractPropertyFromContent(block.content, LDA_PROMPT_NAME_PROPERTY) ||
      this.extractPropertyFromContent(block.content, LDA_PROMPT_NAME_PROPERTY_CAMEL) ||
      ""
    );
  }

  /**
   * Resolve the page name of the queried prompt block
   */
  private chatPromptPageName(block: PromptQueryResult): string {
    const page = block.page || {};
    return page.name || page["original-name"] || "";
  }

  private async extractPrompt(block: PromptBlockLike): Promise<string> {
    const base = this.filterPropertyLines(block.content || "");
    const childTexts = block.children ? await this.collectChildrenText(block.children) : "";
    return this.joinPromptText(base, childTexts);
  }

  /**
   * Join base text and child text, separating them with a blank line when the base has content
   */
  private joinPromptText(base: string, childTexts: string): string {
    if (!childTexts) return base;
    return base.trim().length > 0 ? `${base}\n\n${childTexts}` : childTexts;
  }

  private async collectChildrenText(children: any[], depth = 0): Promise<string> {
    const lines: string[] = [];
    const indent = "  ".repeat(depth);
    for (const child of children) {
      lines.push(...this.childContentLines(child, indent));
      if (child.children) {
        const nested = await this.collectChildrenText(child.children, depth + 1);
        if (nested) lines.push(nested);
      }
    }
    return lines.join("\n");
  }

  /**
   * Format one child block as indented list lines; empty when it has no content
   */
  private childContentLines(child: PromptChildLike, indent: string): string[] {
    const raw = this.filterPropertyLines(child.content || "");
    if (!raw) return [];

    const contentLines = raw.split("\n");
    const first = contentLines[0].replace(/^\s*-\s*/, "").trimStart();
    const lines = [`${indent}- ${first}`];
    for (let i = 1; i < contentLines.length; i++) {
      lines.push(`${indent}  ${contentLines[i]}`);
    }
    return lines;
  }

  private filterPropertyLines(content: string): string {
    if (!content) return "";
    return content
      .split("\n")
      .filter((line) => this.shouldKeepPromptLine(line))
      .join("\n");
  }

  /**
   * Keep a content line unless it is a heading or an LDA operational property
   */
  private shouldKeepPromptLine(line: string): boolean {
    const trimmed = line.trim();
    if (/^#+\s/.test(trimmed)) return false;
    const propMatch = trimmed.match(LOGSEQ_PROPERTY_REGEX);
    if (propMatch) {
      const key = propMatch[1].trim();
      return !key.startsWith("logseq-doc-agent.") && !key.startsWith("logseqDocAgent.");
    }
    return true;
  }

  private extractPropertyFromContent(content: string, propertyName: string): string | null {
    if (!content) return null;
    const pattern = new RegExp(`${propertyName}::\\s*(.+)`);
    const match = content.match(pattern);
    return match ? match[1].trim() : null;
  }
}
