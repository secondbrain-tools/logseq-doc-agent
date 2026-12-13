import { streamText, generateText } from "ai";

/**
 * Manages the execution loop of the AI agent, handling both streaming and blocking modes,
 * tool execution, and message history management.
 */
export class AgentRunner {
  private maxLoops: number;

  constructor(
    private model: any,
    private toolsMap: any,
    private messages: any[],
    private disableStreaming: boolean,
    private options: any = {},
  ) {
    // Use maxLoops from options if provided, otherwise default to 10 (or previously 5)
    // Ensure it's at least 1
    this.maxLoops = Math.max(1, options.maxLoops || 10);
  }

  /**
   * Starts the agent execution loop and returns a readable stream of events.
   * @returns {ReadableStream<any>} A stream of text deltas, tool calls, and tool results.
   */
  run(): ReadableStream<any> {
    // Capture context for the loop
    const currentMessages = [...this.messages];

    return new ReadableStream({
      start: async (controller) => {
        await this.runLoop(controller, currentMessages, 0);
      },
    });
  }

  /**
   * Recursive function that manages the execution loop steps: generation, tool execution, and recursion.
   * @param controller - The stream controller to enqueue events to.
   * @param currentMessages - The current history of messages.
   * @param loopCount - The current iteration of the loop (to prevent infinite loops).
   */
  private async runLoop(
    controller: ReadableStreamDefaultController,
    currentMessages: any[],
    loopCount: number,
  ) {
    if (loopCount >= this.maxLoops) {
      controller.enqueue({ type: "control", value: "max_cycles_reached" });
      controller.close();
      return;
    }

    try {
      console.log(
        `[AgentRunner] Starting loop ${loopCount + 1}, messages: ${currentMessages.length}`,
      );

      const toolsForStream = this.getToolsForStream();
      const { text, toolCalls } = await this.generateResponse(
        controller,
        currentMessages,
        toolsForStream,
      );

      if (toolCalls.length > 0) {
        await this.handleToolCalls(controller, currentMessages, toolCalls);
        await this.runLoop(controller, currentMessages, loopCount + 1);
      } else {
        // No tool calls, we are done
        if (text) {
          currentMessages.push({
            role: "assistant",
            content: [{ type: "text", text: text }],
          });
        }
        controller.close();
      }
    } catch (err) {
      console.error("[AgentRunner] Error in manual loop:", err);
      // Enqueue an explicit error chunk instead of controller.error() so that the
      // error reliably propagates through for-await regardless of the runtime's
      // ReadableStream async-iterator support (varies across Electron versions).
      try {
        controller.enqueue({ type: "error", error: err });
      } catch {
        /* already closed */
      }
      try {
        controller.close();
      } catch {
        /* already closed */
      }
    }
  }

  /**
   * Prepares the tools object for the AI SDK by stripping out the 'execute' method,
   * so that the SDK doesn't automatically execute them.
   * @returns {Object} Tools map without execution logic.
   */
  private getToolsForStream() {
    return Object.fromEntries(
      Object.entries(this.toolsMap).map(([k, v]) => {
        const { execute, ...rest } = v as any;
        return [k, rest];
      }),
    );
  }

  /**
   * Generates a response from the model, either via streaming or blocking call, based on configuration.
   * @param controller - The stream controller.
   * @param messages - Message history.
   * @param tools - Tools available to the model.
   * @returns {Promise<{text: string, toolCalls: any[]}>} The generated text and tool calls.
   */
  private async generateResponse(
    controller: ReadableStreamDefaultController,
    messages: any[],
    tools: any,
  ): Promise<{ text: string; toolCalls: any[] }> {
    if (this.disableStreaming) {
      return this.generateBlocking(controller, messages, tools);
    } else {
      return this.generateStreaming(controller, messages, tools);
    }
  }

  /**
   * Generates a response using `generateText` (blocking implementation), effectively simulating a stream for the client.
   */
  private async generateBlocking(
    controller: ReadableStreamDefaultController,
    messages: any[],
    tools: any,
  ): Promise<{ text: string; toolCalls: any[] }> {
    const options = {
      model: this.model,
      messages: messages,
      tools: tools,
      ...this.options, // Spread extra options (providerOptions, reasoning, etc)
    };

    console.log("[AgentRunner] generateText options:", JSON.stringify(options, null, 2));

    const result = await generateText(options as any);

    // The SDK result carries optional provider-specific fields (reasoning,
    // toolCalls) whose shape varies by provider; read them through a loose view.
    const loose = result as unknown as Record<string, unknown>;
    this.emitBlockingReasoning(controller, loose);

    // Simulate Streaming for Client
    let accumulatedText = "";
    if (result.text) {
      controller.enqueue({ type: "text-delta", textDelta: result.text });
      accumulatedText = result.text;
    }

    const accumulatedToolCalls: any[] = [];
    this.collectBlockingToolCalls(controller, loose, accumulatedToolCalls);

    return { text: accumulatedText, toolCalls: accumulatedToolCalls };
  }

  /**
   * Emits reasoning received from a blocking generateText result.
   * Handles both the array-of-parts (openai) and simple-string shapes.
   */
  private emitBlockingReasoning(
    controller: ReadableStreamDefaultController,
    result: Record<string, unknown>,
  ): void {
    const reasoning = result.reasoning;
    // Log reasoning if present - first only for openai
    if (!reasoning) {
      console.log("[AgentRunner] No reasoning property in blocking result");
      return;
    }

    console.log("[AgentRunner] Reasoning received in blocking:", reasoning);

    if (Array.isArray(reasoning)) {
      for (const part of reasoning) {
        this.enqueueReasoningPart(controller, part);
      }
    } else if (typeof reasoning === "string") {
      // Fallback for simple string reasoning
      controller.enqueue({ type: "reasoning", textDelta: reasoning });
    }
  }

  /**
   * Emits a single reasoning part when it has valid text content.
   * Handles openai structure where empty reasoning objects might appear.
   */
  private enqueueReasoningPart(controller: ReadableStreamDefaultController, part: unknown): void {
    if (part && typeof part === "object" && "text" in part) {
      if (typeof part.text === "string" && part.text.length > 0) {
        controller.enqueue({ type: "reasoning", textDelta: part.text });
      }
    }
  }

  /** Enqueues each blocking-result tool call and accumulates it for the loop. */
  private collectBlockingToolCalls(
    controller: ReadableStreamDefaultController,
    result: Record<string, unknown>,
    accumulatedToolCalls: any[],
  ): void {
    const toolCalls = result.toolCalls;
    if (!Array.isArray(toolCalls) || toolCalls.length === 0) return;

    console.log("[AgentRunner] Blocking result toolCalls:", JSON.stringify(toolCalls));
    for (const tc of toolCalls) {
      const call = tc as Record<string, unknown>;
      const toolCallChunk = {
        type: "tool-call",
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        args: call.args || call.input, // Fix: Map input to args if args is missing
      };
      controller.enqueue(toolCallChunk);
      accumulatedToolCalls.push(toolCallChunk);
    }
  }

  /**
   * Generates a response using `streamText` (streaming implementation), forwarding all events to the client.
   */
  private async generateStreaming(
    controller: ReadableStreamDefaultController,
    messages: any[],
    tools: any,
  ): Promise<{ text: string; toolCalls: any[] }> {
    const options = {
      model: this.model,
      messages: messages,
      tools: tools,
      ...this.options, // Spread extra options (providerOptions, reasoning, etc)
    };

    console.log("[AgentRunner] streamText options:", JSON.stringify(options, null, 2));

    const result = streamText(options as any);

    const reader = result.stream.getReader();
    let accumulatedText = "";
    const accumulatedToolCalls: any[] = [];

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      if (value.type === "reasoning-delta") {
        console.log("[AgentRunner] Streamed reasoning chunk:", value);
      }

      // Forward everything to client
      controller.enqueue(value);

      if (value.type === "tool-call") {
        accumulatedToolCalls.push(value);
      } else if (value.type === "text-delta") {
        accumulatedText += value.text;
      }
    }

    return { text: accumulatedText, toolCalls: accumulatedToolCalls };
  }

  /**
   * Handles execution of tool calls, updating history, and emitting results to the stream.
   * @param controller - The stream controller.
   * @param currentMessages - Message history to update.
   * @param toolCalls - The tool calls to execute.
   */
  private async handleToolCalls(
    controller: ReadableStreamDefaultController,
    currentMessages: any[],
    toolCalls: any[],
  ) {
    // 1. Append Assistant Message (Tool Call) to history
    currentMessages.push({
      role: "assistant",
      content: toolCalls.map((tc) => ({
        type: "tool-call",
        toolCallId: tc.toolCallId,
        toolName: tc.toolName,
        input: tc.input ?? tc.args ?? {},
      })),
    });

    // 2. Execute Tools
    const toolResultParts: any[] = [];

    for (const tc of toolCalls) {
      const resultString = await this.executeSingleToolCall(currentMessages, tc);

      toolResultParts.push(this.buildToolResultPart(tc, resultString));

      // 3. Emit Tool Result to Client (Client expects this chunk)
      controller.enqueue({
        type: "tool-result",
        toolCallId: tc.toolCallId,
        toolName: tc.toolName,
        result: resultString,
      });
    }

    // 4. Append Tool Message (Results) to history
    currentMessages.push({
      role: "tool",
      content: toolResultParts,
    });
  }

  /**
   * Executes one tool call and returns its result as a string, or an error
   * marker when the tool is missing or throws.
   */
  private async executeSingleToolCall(currentMessages: any[], tc: any): Promise<string> {
    const toolName = tc.toolName;
    const toolDef = (this.toolsMap as any)[toolName];

    if (!toolDef || !toolDef.execute) {
      return "Error: Tool not found";
    }

    try {
      // Ensure args is defined object (check input first per recent detailed logs)
      console.log("[AgentRunner] Raw ToolCall object:", JSON.stringify(tc));
      const args = this.resolveToolArgs(tc);

      console.log(`[AgentRunner] Executing tool ${toolName} with args:`, JSON.stringify(args));
      const result = await toolDef.execute(args, {
        messages: currentMessages,
        abortSignal: this.options.abortSignal,
      }); // Pass context including signal
      return typeof result === "string" ? result : JSON.stringify(result);
    } catch (err: any) {
      console.error(`[AgentRunner] Tool ${toolName} execution error:`, err);
      return `Error executing tool: ${err.message}`;
    }
  }

  /**
   * Normalizes a tool call's arguments to an object, parsing JSON strings and
   * falling back to an empty object when parsing fails.
   */
  private resolveToolArgs(tc: any): unknown {
    let args = tc.input || tc.args || {};
    if (typeof args === "string") {
      try {
        args = JSON.parse(args);
      } catch (e) {
        console.error("[AgentRunner] Failed to parse args string:", args);
        args = {};
      }
    }
    return args;
  }

  /** Builds the strict tool-result history entry for a tool call. */
  private buildToolResultPart(tc: any, resultString: string) {
    return {
      type: "tool-result",
      toolCallId: tc.toolCallId,
      toolName: tc.toolName,
      output: {
        // Use strict output structure
        type: "text",
        value: resultString,
      },
    };
  }
}
