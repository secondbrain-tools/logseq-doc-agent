import type { Message, MessagePart } from "../../domain/chat/types";
import type {
  ModelMessage,
  ToolCallPart,
  ToolResultPart,
  TextPart,
  AssistantModelMessage,
  ToolModelMessage,
  UserModelMessage,
  SystemModelMessage,
} from "ai";

export function mapPrompt(messages: Message[], systemPrompt?: string) {
  const instructions: SystemModelMessage[] = systemPrompt
    ? [{ role: "system", content: systemPrompt }]
    : [];
  const history: Exclude<ModelMessage, SystemModelMessage>[] = [];
  for (const message of mapMessages(messages)) {
    if (message.role === "system") {
      instructions.push(message);
    } else {
      history.push(message);
    }
  }
  return { messages: history, instructions: instructions.length > 0 ? instructions : undefined };
}

// --- Shared helpers ---------------------------------------------------------

function toToolResultPart(p: MessagePart): ToolResultPart {
  const resultVal =
    typeof p.toolResult === "object" ? JSON.stringify(p.toolResult) : String(p.toolResult);
  return {
    type: "tool-result",
    toolCallId: p.toolCallId || "unknown",
    toolName: p.toolName,
    output: {
      // Mapped to strict output schema
      type: "text",
      value: resultVal,
    },
    // SDK type definition differs slightly from the locally inferred one
  } as unknown as ToolResultPart;
}

// --- Per-role mappers -------------------------------------------------------

function mapUserMessage(m: Message): ModelMessage[] {
  let contentText = m.content;

  // Append context parts if present. The usecase puts the formatted string
  // into part.text; we append it so the LLM sees the context alongside the
  // user's message.
  const context = (m.parts || [])
    .filter((p) => p.type === "context")
    .map((p) => p.text || "")
    .join("");
  if (context) {
    contentText += context;
  }

  const userMsg: UserModelMessage = {
    role: "user",
    content: [{ type: "text", text: contentText }],
  };
  return [userMsg];
}

interface AssistantMappingState {
  resultMessages: ModelMessage[];
  assistantContent: Array<TextPart | ToolCallPart>;
  toolResults: Array<ToolResultPart>;
}

function flushAssistantContent(s: AssistantMappingState): void {
  if (s.assistantContent.length === 0) return;
  s.resultMessages.push({ role: "assistant", content: [...s.assistantContent] });
  s.assistantContent = [];
}

function flushToolResults(s: AssistantMappingState): void {
  if (s.toolResults.length === 0) return;
  s.resultMessages.push({ role: "tool", content: [...s.toolResults] });
  s.toolResults = [];
}

function applyAssistantPart(s: AssistantMappingState, p: MessagePart, m: Message): void {
  if (p.type === "tool_call") {
    // Flush pending tool results if any (unlikely sequence but safe)
    flushToolResults(s);
    s.assistantContent.push({
      type: "tool-call",
      toolCallId: p.toolCallId || "unknown",
      toolName: p.toolName || "unknown",
      input: p.toolArgs || {},
    });
    return;
  }

  if (p.type === "tool_result") {
    // Flush pending assistant content if any
    flushAssistantContent(s);
    s.toolResults.push(toToolResultPart(p));
    return;
  }

  // Text or other content
  flushToolResults(s);
  s.assistantContent.push({
    type: "text",
    text: p.text || (p.type === "content" ? m.content : ""),
  });
}

function mapAssistantFallback(m: Message): ModelMessage[] {
  const hasTextContent = m.content && m.content.trim().length > 0;
  if (!hasTextContent) return [];

  return [{ role: "assistant", content: [{ type: "text", text: m.content }] }] as ModelMessage[];
}

function mapAssistantMessage(m: Message): ModelMessage[] {
  if (!m.parts || m.parts.length === 0) {
    return mapAssistantFallback(m);
  }

  const state: AssistantMappingState = {
    resultMessages: [],
    assistantContent: [],
    toolResults: [],
  };
  for (const p of m.parts) {
    applyAssistantPart(state, p, m);
  }

  // Flush remainders
  flushAssistantContent(state);
  flushToolResults(state);
  return state.resultMessages;
}

function mapToolMessage(m: Message): ModelMessage[] {
  if (!m.parts || m.parts.length === 0) return [];

  const content = m.parts
    .filter((p) => p.type === "tool_result")
    .map(toToolResultPart);

  if (content.length === 0) return [];
  return [{ role: "tool", content }] as ModelMessage[];
}

function mapSystemMessage(m: Message): ModelMessage[] {
  const sysMsg: SystemModelMessage = {
    role: "system",
    content: m.content || "", // Strict string content
  };
  return [sysMsg];
}

function mapDefaultMessage(m: Message): ModelMessage[] {
  // SDK's ModelMessage union has no entry for app-only roles reaching here
  return [
    {
      role: m.role as unknown as ModelMessage["role"],
      content: [{ type: "text", text: m.content || "" }],
    },
  ] as unknown as ModelMessage[];
}

function mapSingleMessage(m: Message): ModelMessage[] {
  if (m.role === "user") return mapUserMessage(m);
  if (m.role === "assistant") return mapAssistantMessage(m);
  if (m.role === "tool") return mapToolMessage(m);
  if (m.role === "system") return mapSystemMessage(m);
  return mapDefaultMessage(m);
}

// Insert a placeholder assistant response when a tool message would otherwise
// be directly followed by a user message (invalid for the AI SDK).
function withMissingAssistantReplies(messages: ModelMessage[]): ModelMessage[] {
  const fixedMessages: ModelMessage[] = [];
  for (let i = 0; i < messages.length; i++) {
    const current = messages[i];
    const next = messages[i + 1];

    fixedMessages.push(current);

    if (current.role === "tool" && next && next.role === "user") {
      fixedMessages.push({
        role: "assistant",
        content: [{ type: "text", text: "(Tool execution completed)" }],
      });
    }
  }
  return fixedMessages;
}

export function mapMessages(messages: Message[]): ModelMessage[] {
  const flatMessages = messages.flatMap((m) => mapSingleMessage(m));
  return withMissingAssistantReplies(flatMessages);
}
