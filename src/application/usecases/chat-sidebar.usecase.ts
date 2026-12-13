import type { SidebarInjector } from "../ports/sidebar-injector";
import type { Message, MessagePart } from "../../domain/chat/types";
import type { IAIService } from "../ports/ai-service";
import type { ChatlogService } from "../services/chatlog.service";
import type { ChatlogMetadata } from "../../domain/chatlog/types";
import type { IAgentRepository } from "../ports/agent-repository";
import type { AgentDefinition, AgentContext } from "../../domain/agent/types";
import type { PromptTemplateService } from "../services/prompt-template.service";

// Rewrite file with STORE approach for reactivity
import { writable, type Writable, get } from "svelte/store";

/** Shape of one chunk emitted by IAIService.streamAgent (AI SDK stream parts). */
interface AgentStreamChunk {
  type?: string;
  text?: string;
  textDelta?: string;
  toolCallId?: string;
  toolName?: string;
  args?: unknown;
  input?: unknown;
  result?: unknown;
  output?: unknown;
  value?: string;
  error?: unknown;
}

/** Mutable accumulation state for one agent stream run. */
interface AgentStreamState {
  text: string;
  parts: MessagePart[];
  aiMsgId: string;
}
import { PROVIDERS } from "../../domain/settings/index";
import { getContextContent } from "../../infra/logseq/context-utils";
import type { ContextItem } from "../../domain/chat/types";
import { ICONS } from "../../ui/icons";
import { normalizeAiErrorMessage } from "../util/ai-error";

export class ChatSidebarUseCase {
  private isChatOpen = false;
  public messages: Writable<Message[]> = writable([]);
  public isMergeOn: Writable<boolean> = writable(true);
  private isLoading: Writable<boolean> = writable(false);
  private abortController: AbortController | null = null;

  // Chatlog state
  public currentChatlogId: Writable<string | null> = writable(null);
  private currentModel: string = "";
  private currentProvider: string = "";

  // History modal state (shared between ChatInterface and ChatHeaderActions)
  private historyModalOpen: Writable<boolean> = writable(false);

  // Agent state
  public agents: Writable<AgentDefinition[]> = writable([]);
  public selectedAgent: Writable<string> = writable("");
  public showContinueButton: Writable<boolean> = writable(false);
  private lastReasoningEffort: "none" | "low" | "medium" | "high" | undefined;

  constructor(
    private sidebarInjector: SidebarInjector,
    private aiService: IAIService,
    private chatlogService?: ChatlogService,
    private agentRepository?: IAgentRepository,
    private promptTemplateService?: PromptTemplateService,
  ) {
    // E2E test hook — allows injecting messages without AI conversation
    if (typeof window !== "undefined") {
      (window as any).__LDA_TEST_SET_CHAT_MESSAGES__ = (msgs: Message[]) => this.messages.set(msgs);
    }
  }

  /**
   * Load available agents from repository
   */
  async loadAgents(): Promise<void> {
    if (!this.agentRepository) {
      console.warn("[ChatSidebarUseCase] AgentRepository not available");
      return;
    }

    try {
      const agentList = await this.agentRepository.getAllAgents();
      this.agents.set(agentList);

      // Select default agent if none selected
      const currentSelected = get(this.selectedAgent);
      if (!currentSelected || !agentList.find((a) => a.name === currentSelected)) {
        const defaultAgent = await this.agentRepository.getDefaultAgent();
        if (defaultAgent) {
          this.selectedAgent.set(defaultAgent.name);
        } else if (agentList.length > 0) {
          // Fallback to first agent alphabetically
          const sorted = [...agentList].sort((a, b) => a.name.localeCompare(b.name));
          this.selectedAgent.set(sorted[0].name);
        }
      }

      console.log(`[ChatSidebarUseCase] Loaded ${agentList.length} agents`);
    } catch (error) {
      console.error("[ChatSidebarUseCase] Error loading agents:", error);
    }
  }

  // Signal for focus request
  public focusSignal: Writable<number> = writable(0);
  // Signal for expand/collapse input request
  public expandSignal: Writable<number> = writable(0);

  stopGeneration() {
    if (this.abortController) {
      console.log("[ChatSidebarUseCase] Stopping generation...");
      this.abortController.abort();
      this.abortController = null;
      this.isLoading.set(false);
    }
  }

  private readonly TITLE = "Doc Agent";

  toggleExpand() {
    if (!this.isChatOpen) {
      this.openChat();
    }
    // Toggle Window Maximization
    this.sidebarInjector.toggleWindowMaximize(this.TITLE);
  }

  // Lazy component loading breaks the services <-> usecase <-> component
  // import cycle; the chat UI loads on demand when the sidebar opens.
  private async getSidebarConfig() {
    const toggleMerge = () => {
      this.isMergeOn.update((v) => !v);
      this.updateSidebar();
    };

    const [{ default: ChatContainer }, { default: ChatHeaderActions }] = await Promise.all([
      import("../../ui/components/chat/ChatContainer.svelte"),
      import("../../ui/components/chat/ChatHeaderActions.svelte"),
    ]);

    return {
      component: ChatContainer,
      props: {
        messages: this.messages,
        isLoading: this.isLoading,
        currentChatlogId: this.currentChatlogId,
        historyModalOpen: this.historyModalOpen,
        isMergeOn: this.isMergeOn,
        agents: this.agents,
        selectedAgent: this.selectedAgent,

        focusSignal: this.focusSignal,
        expandSignal: this.expandSignal,
        showContinueButton: this.showContinueButton,
        onContinue: () => this.continueGeneration(),
        onSendMessage: (
          text: string,
          modelId: string,
          providerId: string,
          merge: boolean,
          reasoningEffort?: "none" | "low" | "medium" | "high",
          agentName?: string,
          contextItems?: any[],
          selectedPrompts?: string[],
        ) =>
          this.handleUserMessage(
            text,
            modelId,
            providerId,
            merge,
            reasoningEffort,
            agentName,
            contextItems,
            selectedPrompts,
          ),
        onStop: () => this.stopGeneration(),
        onClose: () => {
          this.isChatOpen = false;
        },
        onLoadChatlog: (id: string) => this.loadChatlog(id),
        onListChatlogs: () => this.listChatlogs(),
        onDeleteChatlog: (id: string) => this.deleteChatlog(id),
        onAgentListOpen: () => {
          this.loadAgents();
        },
        headerActions: ChatHeaderActions,
        headerActionsProps: {
          onReset: () => this.resetChat(),
          onHistoryClick: () => this.historyModalOpen.set(true),
          isLoading: this.isLoading,
        },
        menuOptions: [
          {
            label: "Merge",
            action: toggleMerge,
            checked: get(this.isMergeOn),
          },
        ],
      },
      title: "Doc Agent",
      icon: ICONS.docagent,
      options: {
        onMaximize: () => {
          this.focusSignal.update((n) => n + 1);
        },
      },
    };
  }

  async openChat(options?: { focus?: boolean }) {
    if (this.isChatOpen) {
      if (options?.focus) {
        this.focusSignal.update((n) => n + 1);
      }
      return;
    }

    if (options?.focus) {
      this.focusSignal.update((n) => n + 1);
    }

    this.isChatOpen = true;

    // Reset expand signal on new open to ensure clean state
    this.expandSignal.set(0);

    // Load agents on chat open
    this.loadAgents();

    // Don't show default greeting - agent prompt will provide context
    if (get(this.messages).length === 0) {
      this.messages.set([]);
    }

    const config = await this.getSidebarConfig();
    this.sidebarInjector.injectIntoSidebar(
      config.component,
      config.props,
      config.title,
      config.icon,
      config.options,
    );
  }

  private async updateSidebar() {
    if (!this.isChatOpen) return;
    const config = await this.getSidebarConfig();
    this.sidebarInjector.injectIntoSidebar(
      config.component,
      config.props,
      config.title,
      config.icon,
      config.options,
    );
  }

  /**
   * Start a new chat session
   */
  newChat() {
    this.currentChatlogId.set(null);
    // Don't show default greeting - agent prompt provides context
    this.messages.set([]);
    this.showContinueButton.set(false);
    this.isLoading.set(false);
    // Reload agents in case new ones were added
    this.loadAgents();
  }

  resetChat() {
    this.newChat();
  }

  /**
   * Load a chatlog by ID
   */
  async loadChatlog(id: string): Promise<boolean> {
    if (!this.chatlogService) {
      console.warn("[ChatSidebarUseCase] ChatlogService not available");
      return false;
    }

    try {
      const entry = await this.chatlogService.loadChatlog(id);
      if (entry) {
        this.currentChatlogId.set(id);
        this.messages.set(entry.messages);
        this.showContinueButton.set(false);
        this.currentModel = entry.metadata.model || "";
        this.currentProvider = entry.metadata.provider || "";
        // Reload agents when loading chatlog
        await this.loadAgents();
        return true;
      }
      return false;
    } catch (error) {
      console.error("[ChatSidebarUseCase] Error loading chatlog:", error);
      return false;
    }
  }

  /**
   * List all available chatlogs
   */
  async listChatlogs(): Promise<ChatlogMetadata[]> {
    if (!this.chatlogService) {
      return [];
    }
    return this.chatlogService.listChatlogs();
  }

  /**
   * Delete a chatlog
   */
  async deleteChatlog(id: string): Promise<void> {
    if (!this.chatlogService) return;
    await this.chatlogService.deleteChatlog(id);
  }

  /**
   * Request to save current chat session.
   * Delegates to ChatlogService which handles concurrency and title generation.
   */
  private async requestSave(modelId: string, providerId: string): Promise<void> {
    if (!this.chatlogService) return;

    let id = get(this.currentChatlogId);
    const msgs = get(this.messages);

    if (!id) {
      // Create new chatlog - generate ID here so we can track it
      id = this.chatlogService.generateId();
      this.currentChatlogId.set(id);
    }

    await this.chatlogService.requestSave(id, msgs, modelId, providerId);
  }

  private async getSystemPromptBase(): Promise<string> {
    if (!this.promptTemplateService) return "";
    const sysPrompt = await this.promptTemplateService.getSystemPrompt();
    return sysPrompt ? sysPrompt.content : "";
  }

  private defaultAgentContext(systemPrompt: string): AgentContext | undefined {
    return systemPrompt
      ? { prompt: systemPrompt, allowedTools: ["*"], agentName: "DocAgent" }
      : undefined;
  }

  private mergeAgentPrompt(systemPrompt: string, agent: AgentDefinition): string {
    if (systemPrompt && agent.prompt) {
      return `${systemPrompt}\n\n---\n\n${agent.prompt}`;
    }
    return agent.prompt || systemPrompt;
  }

  /**
   * Build AgentContext from selected agent name and selected prompts
   */
  private async buildAgentContext(agentName?: string): Promise<AgentContext | undefined> {
    const systemPrompt = await this.getSystemPromptBase();

    if (!agentName) {
      return this.defaultAgentContext(systemPrompt);
    }

    const agentList = get(this.agents);
    const agent = agentList.find((a) => a.name === agentName);

    if (!agent) {
      console.warn(`[ChatSidebarUseCase] Agent not found: ${agentName}`);
      return this.defaultAgentContext(systemPrompt);
    }

    return {
      agentName: agent.name,
      prompt: this.mergeAgentPrompt(systemPrompt, agent),
      allowedTools: agent.tools,
    };
  }

  private async handleUserMessage(
    text: string,
    modelId: string,
    providerId: string,
    merge: boolean,
    reasoningEffort?: "none" | "low" | "medium" | "high",
    agentName?: string,
    contextItems?: ContextItem[],
    selectedPrompts?: string[],
  ) {
    // Reset continue button when user types
    this.showContinueButton.set(false);
    this.lastReasoningEffort = reasoningEffort;
    this.currentModel = modelId;
    this.currentProvider = providerId;

    // 0. Inject Context
    const parts = await this.collectContextParts(contextItems);

    // 1. Add User Prompt parts (display-only tags; content goes into prepended text)
    const prependedPromptsText = await this.appendPromptParts(parts, selectedPrompts);

    const userMessageContent = prependedPromptsText + text;

    this.appendUserMessage(userMessageContent, parts);

    await this.executeAgentStream(modelId, providerId, merge, reasoningEffort, agentName);
  }

  private async collectContextParts(contextItems?: ContextItem[]): Promise<MessagePart[]> {
    const parts: MessagePart[] = [];
    if (!contextItems || contextItems.length === 0) return parts;

    this.isLoading.set(true); // Show loading while fetching context
    try {
      for (const item of contextItems) {
        const content = await getContextContent(item);
        const formattedText = `\n\n--- Context: ${item.name} ---\n${content}\n---------------------------`;

        parts.push({
          type: "context",
          text: formattedText,
          contextName: item.name,
          contextContent: content,
        });
      }
    } catch (err) {
      console.error("Failed to fetch context", err);
    }
    return parts;
  }

  /** Adds display-only prompt tags to `parts`; returns their prepended content text. */
  private async appendPromptParts(
    parts: MessagePart[],
    selectedPrompts?: string[],
  ): Promise<string> {
    if (!selectedPrompts || selectedPrompts.length === 0) return "";

    let prependedPromptsText = "";
    for (const pName of selectedPrompts) {
      parts.push({ type: "prompt", promptName: pName });
      if (this.promptTemplateService) {
        const content = await this.promptTemplateService.resolvePromptContent(pName);
        if (content) {
          prependedPromptsText += `${content}\n\n`;
        }
      }
    }
    return prependedPromptsText;
  }

  private appendUserMessage(userMessageContent: string, parts: MessagePart[]): void {
    // 2. Add User Message
    if (parts.length > 0) {
      parts.push({
        type: "content",
        text: userMessageContent,
      });
    }
    this.updateMessages((msgs) => [
      ...msgs,
      {
        id: Date.now().toString(),
        role: "user",
        content: userMessageContent,
        parts: parts.length > 0 ? parts : undefined,
      },
    ]);
  }

  public async continueGeneration() {
    this.showContinueButton.set(false);
    const merge = get(this.isMergeOn);
    const agentName = get(this.selectedAgent);

    await this.executeAgentStream(
      this.currentModel,
      this.currentProvider,
      merge,
      this.lastReasoningEffort,
      agentName,
    );
  }

  private readonly agentChunkHandlers: Record<
    string,
    (state: AgentStreamState, chunk: AgentStreamChunk) => void
  > = {
    "text-delta": (state, chunk) => this.handleTextDelta(state, chunk),
    "tool-call": (state, chunk) => this.handleToolCall(state, chunk),
    "tool-result": (state, chunk) => this.handleToolResult(state, chunk),
    reasoning: (state, chunk) => this.handleReasoningDelta(state, chunk),
    "reasoning-delta": (state, chunk) => this.handleReasoningDelta(state, chunk),
    control: (state, chunk) => this.handleControlChunk(state, chunk),
    error: (state, chunk) => this.handleChunkError(state, chunk),
  };

  private async executeAgentStream(
    modelId: string,
    providerId: string,
    merge: boolean,
    reasoningEffort?: "none" | "low" | "medium" | "high",
    agentName?: string,
  ) {
    this.isLoading.set(true);
    const aiMsgId = (Date.now() + 1).toString();

    try {
      this.updateMessages((msgs) => [
        ...msgs,
        {
          id: aiMsgId,
          role: "assistant",
          content: "",
          personality: "Agent",
          parts: [],
        },
      ]);

      const currentMessages = get(this.messages);
      const agentContext = await this.buildAgentContext(agentName);

      this.abortController = new AbortController();

      const stream = await this.aiService.streamAgent(
        currentMessages,
        modelId,
        providerId,
        merge,
        reasoningEffort,
        agentContext,
        this.abortController.signal,
      );

      await this.consumeAgentStream(stream, aiMsgId);
    } catch (error) {
      this.handleAgentStreamFailure(error, aiMsgId);
    } finally {
      this.isLoading.set(false);
      this.abortController = null;
      this.requestSave(modelId, providerId);
    }
  }

  /**
   * Reads the agent stream to completion, applying each chunk to the live
   * assistant message. State is re-published after every chunk.
   */
  private async consumeAgentStream(stream: ReadableStream<any>, aiMsgId: string) {
    const state: AgentStreamState = { text: "", parts: [], aiMsgId };

    try {
      const reader = stream.getReader();
      while (true) {
        const { done, value: chunk } = await reader.read();
        if (done) break;

        this.applyAgentChunk(chunk, state);
        this.publishAgentMessage(state);
      }
    } catch (streamError) {
      this.handleStreamReadError(streamError);
    }
  }

  private applyAgentChunk(chunk: AgentStreamChunk, state: AgentStreamState): void {
    const handler = this.agentChunkHandlers[chunk.type ?? ""];
    handler?.(state, chunk);
  }

  private publishAgentMessage(state: AgentStreamState): void {
    this.updateMessages((msgs) =>
      msgs.map((m) =>
        m.id === state.aiMsgId
          ? {
              ...m,
              content: state.text,
              parts: [...state.parts],
            }
          : m,
      ),
    );
  }

  private handleTextDelta(state: AgentStreamState, chunk: AgentStreamChunk): void {
    this.tryCollapseLastReasoning(state.parts, state.aiMsgId);
    const textDelta = chunk.text || chunk.textDelta || "";
    state.text += textDelta;
    this.appendPartText(state.parts, "content", textDelta);
  }

  private handleToolCall(state: AgentStreamState, chunk: AgentStreamChunk): void {
    this.tryCollapseLastReasoning(state.parts, state.aiMsgId);
    state.parts.push({
      type: "tool_call",
      toolCallId: chunk.toolCallId,
      toolName: chunk.toolName,
      toolArgs: chunk.args || chunk.input,
    });
  }

  private handleToolResult(state: AgentStreamState, chunk: AgentStreamChunk): void {
    state.parts.push({
      type: "tool_result",
      toolCallId: chunk.toolCallId,
      toolName: chunk.toolName,
      toolResult: chunk.result || chunk.output,
    });
  }

  private handleReasoningDelta(state: AgentStreamState, chunk: AgentStreamChunk): void {
    const reasoningDelta = chunk.textDelta || chunk.text || "";
    this.appendPartText(state.parts, "reasoning", reasoningDelta);
  }

  private handleControlChunk(_state: AgentStreamState, chunk: AgentStreamChunk): void {
    if (chunk.value === "max_cycles_reached") {
      this.showContinueButton.set(true);
    }
  }

  private handleChunkError(_state: AgentStreamState, chunk: AgentStreamChunk): void {
    // AgentRunner encodes errors as explicit chunks so they reliably
    // reach this loop even in Electron runtimes that don't propagate
    // controller.error() through for-await.
    throw chunk.error;
  }

  private handleStreamReadError(streamError: unknown): void {
    if (this.isAbortError(streamError)) {
      console.log("[ChatSidebar] Stream aborted by user");
      return;
    }
    console.error("[ChatSidebar] Error consuming stream:", streamError);
    throw streamError;
  }

  private handleAgentStreamFailure(error: unknown, aiMsgId: string): void {
    if (this.isAbortError(error)) {
      console.log("[ChatSidebar] Generation aborted (catch block)");
      return;
    }
    console.error("[ChatSidebar] Error getting AI response:", error);
    const displayMessage = normalizeAiErrorMessage(error);
    this.updateMessages((msgs) =>
      msgs.map((m) =>
        m.id === aiMsgId
          ? {
              ...m,
              content: `**Error:** ${displayMessage}`,
            }
          : m,
      ),
    );
    try {
      (window as any).logseq?.UI?.showMsg?.(displayMessage, "error");
    } catch {
      // showMsg failure must never shadow the original error
    }
  }

  // DOM AbortError is duck-typed: rejections may be any thrown value.
  private isAbortError(error: unknown): boolean {
    return (
      typeof error === "object" && error !== null && "name" in error && error.name === "AbortError"
    );
  }

  private updateMessages(fn: (msgs: Message[]) => Message[]) {
    this.messages.update(fn);
  }

  private appendPartText(parts: any[], type: "content" | "reasoning", text: string) {
    if (parts.length === 0 || parts[parts.length - 1].type !== type) {
      parts.push({ type, text });
    } else {
      const lastIdx = parts.length - 1;
      const current = parts[lastIdx].text || "";
      parts[lastIdx] = { ...parts[lastIdx], text: current + text };
    }
  }

  private tryCollapseLastReasoning(parts: any[], aiMsgId: string) {
    if (parts.length === 0) return;

    const lastIdx = parts.length - 1;
    const lastPart = parts[lastIdx];

    if (lastPart.type === "reasoning" && !lastPart.isCollapsed) {
      setTimeout(() => {
        if (parts[lastIdx] && parts[lastIdx].type === "reasoning") {
          parts[lastIdx] = { ...parts[lastIdx], isCollapsed: true };
          this.updateMessages((msgs) =>
            msgs.map((m) =>
              m.id === aiMsgId
                ? {
                    ...m,
                    parts: [...parts],
                  }
                : m,
            ),
          );
        }
      }, 2000);
    }
  }

  dispose() {
    this.stopGeneration();
  }
}
