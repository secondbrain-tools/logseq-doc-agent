import { tool } from "ai";
import { z } from "zod";
import {
  type LogseqSelection,
  type LogseqBlock,
  type LogseqPage,
  isLogseqBlockEntity,
} from "./types";
import {
  filterPropertyLinesFromContent,
  LOGSEQ_INTERNAL_CONTENT_PROPERTIES,
  LOGSEQ_PROPERTY_REGEX,
} from "../../../domain/logseq/properties";
import { getCurrentLogseqApi } from "../../logseq";
import type { LogseqApi } from "../../../application/ports/logseq-ports";

function isIntegerId(value: string): boolean {
  return /^\d+$/.test(value.trim());
}

/** Resolve page by optional document identifier (name, uuid, or integer id). Returns null if not found. */
async function resolvePage(document?: string | number | null): Promise<LogseqPage | null> {
  const logseq = getCurrentLogseqApi();
  const raw = document === undefined || document === null ? "" : String(document).trim();
  if (raw === "") {
    return logseq.getCurrentPage();
  }

  let page = await logseq.getPage(raw);
  if (page) return page;

  if (isIntegerId(raw)) {
    const id = Number(raw);
    const allPages = await logseq.getAllPages();
    if (Array.isArray(allPages)) {
      const byId = allPages.find((p: any) => p.id === id);
      if (byId) return byId;
    }
  }

  return null;
}

function pageReference(page: LogseqPage): string {
  return page.uuid ?? page.name ?? page.originalName ?? String(page.id ?? "");
}

async function loadPageBlocks(
  logseq: LogseqApi,
  page: LogseqPage,
  context: { mergeDefault: boolean; mergeBoth: boolean },
): Promise<LogseqBlock[]> {
  const pageRef = pageReference(page);
  const blocks = pageRef ? (await logseq.getPageBlocksTree(pageRef)) || [] : [];
  if (context.mergeDefault || context.mergeBoth) {
    return applyMergeLogicToTree(blocks, context);
  }
  return blocks;
}

export const createGetLogseqDocumentTool = (context: {
  mergeDefault: boolean;
  mergeBoth: boolean;
}) =>
  tool({
    description:
      "Returns a Logseq page as a markdown tree with IDs. Leave document empty for the current document, or pass a document name, UUID, or integer id.",
    inputSchema: z.object({
      document: z
        .string()
        .optional()
        .describe(
          "Optional: document name, UUID, or integer id. Omit or leave empty for the current document.",
        ),
    }),
    execute: async (args: { document?: string }) => {
      const logseq = getCurrentLogseqApi();

      const currentPage = await resolvePage(args?.document);
      if (!currentPage) {
        return args?.document
          ? `Document not found: "${args.document}".`
          : "No document currently active.";
      }

      const blocks = await loadPageBlocks(logseq, currentPage, context);
      return buildDocumentResponse(currentPage, blocks);
    },
  } as any);

function mergeAnnotationContent(
  newBlock: LogseqBlock,
  match: RegExpMatchArray,
  context: { mergeDefault: boolean; mergeBoth: boolean },
): void {
  const mergeData = JSON.parse(match[1]);
  if (!mergeData) return;
  const cleanedBody = cleanBlockContent(newBlock.content);

  if (context.mergeBoth) {
    newBlock.content = `[BASE]\n${mergeData.base || ""}\n[PROPOSED]\n${cleanedBody}`;
  } else if (context.mergeDefault) {
    newBlock.content = cleanedBody;
  }
}

function applyMergeAnnotation(
  newBlock: LogseqBlock,
  context: { mergeDefault: boolean; mergeBoth: boolean },
): void {
  const content = newBlock.content || "";
  const match = content.match(/logseq-doc-agent\.merge::\s*(.+)/);
  if (!match || !match[1]) return;
  try {
    mergeAnnotationContent(newBlock, match, context);
  } catch (e) {}
}

export function applyMergeLogicToTree(
  blocks: LogseqBlock[],
  context: { mergeDefault: boolean; mergeBoth: boolean },
): LogseqBlock[] {
  return blocks.map((block) => {
    const newBlock = { ...block };
    applyMergeAnnotation(newBlock, context);

    if (newBlock.children && newBlock.children.length > 0) {
      newBlock.children = applyMergeLogicToTree(newBlock.children, context);
    }

    return newBlock;
  });
}

export function buildDocumentResponse(selection: LogseqSelection, blocks: LogseqBlock[]) {
  const summaryLines = describeSelection(selection);
  const blockTree = formatBlockTree(blocks);

  if (!blockTree) {
    return [...summaryLines, "", "(no blocks)"].join("\n");
  }

  return [...summaryLines, "", blockTree].join("\n");
}

/** First candidate that is a non-empty string, else "". */
function pickLabel(...candidates: unknown[]): string {
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.length > 0) {
      return candidate;
    }
  }
  return "";
}

function describeBlockSelection(selection: LogseqBlock) {
  const pageLabel = extractPageLabel(selection);
  const blockLabel =
    selection.id !== undefined ? `id:${selection.id}` : selection.uuid || "unknown-block";
  const preview = cleanBlockContent(selection.content) || "(empty block)";
  return [
    "Selection Type: block",
    `Page: ${pageLabel}`,
    `Active Block ID: ${blockLabel}`,
    `Active Block Preview: ${preview}`,
  ];
}

function describePageSelection(selection: LogseqPage) {
  const pageName =
    pickLabel(selection.originalName, selection.name, selection.uuid) || "Untitled Page";
  const pageLabel = selection.id ? `${pageName} (id:${selection.id})` : pageName;
  return ["Selection Type: page", `Page: ${pageLabel}`];
}

function describeSelection(selection: LogseqSelection) {
  if (isLogseqBlockEntity(selection)) {
    return describeBlockSelection(selection);
  }
  return describePageSelection(selection);
}

function extractPageLabel(selection: LogseqBlock) {
  const page = selection.page;
  if (typeof page === "object" && page !== null) {
    const label = pickLabel(page.originalName, page.name, page.uuid) || "Unknown Page";
    return page.id ? `${label} (id:${page.id})` : label;
  }
  if (typeof page === "string" && page.length > 0) {
    return page;
  }
  return "Unknown Page";
}

export function formatBlockTree(blocks: LogseqBlock[], depth: number = 0): string {
  if (!blocks || blocks.length === 0) return "";
  return blocks.map((block, idx) => formatSingleBlock(block, depth, idx + 1)).join("\n");
}

function isOrderedBlock(block: LogseqBlock): boolean {
  return (
    block.properties?.["logseq.orderListType"] === "number" ||
    block.properties?.logseqOrderListType === "number" ||
    block.properties?.["logseq.order-list-type"] === "number"
  );
}

function formatBlockLines(content: string, indent: string): string {
  const contentIndent = indent + "  ";
  return content
    .split("\n")
    .map((line, idx) => (idx === 0 ? line : `${contentIndent}${line}`))
    .join("\n");
}

function appendChildBlocks(result: string, block: LogseqBlock, depth: number): string {
  if (!block.children || block.children.length === 0) return result;
  const childrenStr = formatBlockTree(block.children, depth + 1);
  return childrenStr ? `${result}\n${childrenStr}` : result;
}

function formatSingleBlock(block: LogseqBlock, depth: number, siblingNumber: number): string {
  const indent = "  ".repeat(depth);
  const content = cleanBlockContent(block.content) || "(empty block)";
  const bullet = isOrderedBlock(block) ? `${siblingNumber}. ` : "- ";
  const idLabel =
    block.id !== undefined ? `id:${block.id}` : block.uuid ? `uuid:${block.uuid}` : "block";
  const result = `${indent}${bullet}${idLabel} ${formatBlockLines(content, indent)}`;
  return appendChildBlocks(result, block, depth);
}

export function cleanBlockContent(content?: string | null) {
  if (!content) {
    return "";
  }

  const afterLda = filterPropertyLinesFromContent(content);
  const filtered = afterLda
    .split("\n")
    .filter((line) => {
      const trimmed = line.trim();
      const propMatch = trimmed.match(LOGSEQ_PROPERTY_REGEX);
      if (!propMatch) return true;
      const key = propMatch[1].trim();
      return !(LOGSEQ_INTERNAL_CONTENT_PROPERTIES as readonly string[]).includes(key);
    })
    .map((line) => line.trimEnd());

  return filtered.join("\n").trim();
}
