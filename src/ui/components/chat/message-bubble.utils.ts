import type { Message, MessagePart } from "../../../domain/chat/types";

export function findToolResult(
  message: Message,
  toolCallId: string | undefined,
): MessagePart | undefined {
  if (!toolCallId || !message.parts) return undefined;
  return message.parts.find((p) => p.type === "tool_result" && p.toolCallId === toolCallId);
}

// Extract quoted content from our new return messages
function extractQuote(s: string): string {
  const match = s.match(/"([^"]+)"/);
  return match ? match[1] : "";
}

type ToolSummaryArgs = { id?: string; content?: string };
type ToolSummaryHandler = (
  args: ToolSummaryArgs,
  output: string,
  truncate: (s: string) => string,
) => string;

function getBlockSummary(args: ToolSummaryArgs, output: string): string {
  let blockContent = output;
  try {
    const parsed = JSON.parse(output);
    if (parsed.content) blockContent = parsed.content;
  } catch {}
  // If it's just block content string
  if (output && !output.startsWith("{")) blockContent = output;
  return blockContent ? `"${blockContent}"` : args.id ? `#${args.id}` : "";
}

function setBlockSummary(args: ToolSummaryArgs, _output: string, truncate: (s: string) => string) {
  return args.content ? `"${truncate(args.content)}"` : "";
}

function removedBlockSummary(args: ToolSummaryArgs, output: string, truncate: (s: string) => string) {
  const content = truncate(extractQuote(output));
  return content ? `"${content}"` : args.id ? `#${args.id}` : "";
}

const toolSummaryHandlers: Record<string, ToolSummaryHandler> = {
  addBlock: setBlockSummary,
  updateBlock: setBlockSummary,
  deleteBlock: removedBlockSummary,
  moveBlock: removedBlockSummary,
  getBlock: getBlockSummary,
  getLogseqDocument: () => "current page",
};

export function getToolSummary(part: MessagePart, result?: any): string {
  const args = part.toolArgs || {};
  const output =
    typeof result?.toolResult === "string"
      ? result.toolResult
      : JSON.stringify(result?.toolResult || "");
  const truncate = (s: string) => (s.length > 50 ? s.slice(0, 50) + "…" : s);
  const handler = part.toolName ? toolSummaryHandlers[part.toolName] : undefined;
  return handler ? handler(args, output, truncate) : "";
}

// --- Grouping Logic ---

export type ToolSubGroup = {
  toolName: string;
  parts: { part: MessagePart; index: number; result?: MessagePart }[];
  count: number;
  label: string;
};

type ToolGroup = {
  type: "tool_group";
  subgroups: ToolSubGroup[];
  collapsed: boolean;
  label: string;
};

export type DisplayItem = { type: "part"; part: MessagePart; index: number } | ToolGroup;

export function buildDisplayItems(msg: Message): DisplayItem[] {
  if (!msg.parts) return [];
  const items: DisplayItem[] = [];
  let currentGroup: {
    part: MessagePart;
    index: number;
    result?: MessagePart;
  }[] = [];

  for (let i = 0; i < msg.parts.length; i++) {
    const part = msg.parts[i];

    if (part.type === "tool_call") {
      const result = findToolResult(msg, part.toolCallId);
      currentGroup.push({ part, index: i, result });
    } else {
      // Flush group if exists
      if (currentGroup.length > 0) {
        flushGroup(items, currentGroup);
        currentGroup = [];
      }
      if (part.type !== "tool_result") {
        // Hide standalone tool_results (handled in call)
        items.push({ type: "part", part, index: i });
      }
    }
  }
  // Flush remaining
  if (currentGroup.length > 0) {
    flushGroup(items, currentGroup);
  }
  return items;
}

function flushGroup(
  items: DisplayItem[],
  group: { part: MessagePart; index: number; result?: MessagePart }[],
) {
  if (group.length === 1) {
    items.push({
      type: "part",
      part: group[0].part,
      index: group[0].index,
    });
    return;
  }

  // Identify subgroups
  const subgroups: ToolSubGroup[] = [];
  let currentSub: {
    part: MessagePart;
    index: number;
    result?: MessagePart;
  }[] = [];

  for (const item of group) {
    if (currentSub.length === 0) {
      currentSub.push(item);
    } else {
      const prevName = currentSub[0].part.toolName;
      if (item.part.toolName === prevName) {
        currentSub.push(item);
      } else {
        // Flush sub
        subgroups.push({
          toolName: prevName || "unknown",
          parts: currentSub,
          count: currentSub.length,
          label: `${currentSub.length} × ${prevName}`,
        });
        currentSub = [item];
      }
    }
  }
  // Flush last
  if (currentSub.length > 0) {
    const name = currentSub[0].part.toolName;
    subgroups.push({
      toolName: name || "unknown",
      parts: currentSub,
      count: currentSub.length,
      label: `${currentSub.length} × ${name}`,
    });
  }

  const totalTools = group.length;
  let label = "";

  if (subgroups.length === 1) {
    label = subgroups[0].label;
  } else {
    label = `${totalTools} tools`;
  }

  items.push({
    type: "tool_group",
    subgroups,
    collapsed: true,
    label,
  });
}
