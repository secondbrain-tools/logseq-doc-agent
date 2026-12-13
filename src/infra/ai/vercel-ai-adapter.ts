import { createTools, filterTools } from "./tools/index";
import { generateText, generateObject } from "ai";
import type { IAIService } from "../../application/ports/ai-service";
import type { Message } from "../../domain/chat/types";
import type { AgentContext } from "../../domain/agent/types";
import { mapPrompt } from "./message-mapper";
import { ModelFactory } from "./model-factory";
import { AgentRunner } from "./agent-runner";
import { getCognitiveForcingPrompt } from "../../domain/evaluation/cognitive-forcing.prompt";
import { ChatlogReplayAIService } from "./chatlog-replay-ai";

import type { ISettingsPort } from "../../application/ports/settings-port";
/** Minimal typed view of the window for E2E test replay injection. */
interface ReplayChatlogWindow {
  __LDA_REPLAY_CHATLOG__?: unknown;
}

export class VercelAIAdapter implements IAIService {
  private modelFactory: ModelFactory;
  private settingsAdapter: ISettingsPort;

  constructor(settingsAdapter: ISettingsPort) {
    this.modelFactory = new ModelFactory();
    this.settingsAdapter = settingsAdapter;
  }

  async streamAgent(
    messages: Message[],
    modelId: string,
    providerId: string,
    merge: boolean = true,
    reasoningEffort?: "none" | "low" | "medium" | "high",
    agentContext?: AgentContext,
    signal?: AbortSignal,
  ): Promise<ReadableStream<any>> {
    const replay = await this.streamReplayIfNeeded(
      messages,
      modelId,
      providerId,
      merge,
      reasoningEffort,
      agentContext,
      signal,
    );
    if (replay) {
      return replay;
    }

    console.log("[VercelAIAdapter] streamAgent called", {
      modelId,
      providerId,
      merge,
      reasoningEffort,
      agentName: agentContext?.agentName,
    });

    const disableStreaming = this.modelFactory.isStreamingDisabled(modelId, providerId);
    // Use ModelConfig via configureModel to handle middleware and provider options
    const { model, options } = this.modelFactory.configureModel(
      modelId,
      providerId,
      reasoningEffort,
    );
    const maxAgentCycles = this.settingsAdapter.get<number>("maxAgentCycles", 10);
    const toolsMap = this.buildToolsMap(merge, agentContext);
    const systemPrompt = this.resolveSystemPrompt(agentContext);

    const prompt = mapPrompt(messages, systemPrompt);
    const runner = new AgentRunner(model, toolsMap, prompt.messages, disableStreaming, {
      ...options,
      instructions: prompt.instructions,
      abortSignal: signal,
      maxLoops: maxAgentCycles,
    });
    return runner.run();
  }
  // E2E TEST REPLAY: If a pre-scripted chatlog was injected, delegate to the replay service
  private async streamReplayIfNeeded(
    messages: Message[],
    modelId: string,
    providerId: string,
    merge: boolean,
    reasoningEffort?: "none" | "low" | "medium" | "high",
    agentContext?: AgentContext,
    signal?: AbortSignal,
  ): Promise<ReadableStream<any> | null> {
    // E2E test harness injects the replay chatlog directly on window
    const win = window as Window & ReplayChatlogWindow;
    if (!win.__LDA_REPLAY_CHATLOG__) {
      return null;
    }
    console.log(
      "[VercelAIAdapter] Replay chatlog detected — delegating to ChatlogReplayAIService",
    );
    const mergeDefault = this.settingsAdapter.get<boolean>("get_merged_content_default", true);
    const mergeBoth = this.settingsAdapter.get<boolean>("get_merged_content_both", false);
    const tools = createTools({ merge, mergeDefault, mergeBoth });
    const replayService = new ChatlogReplayAIService(win.__LDA_REPLAY_CHATLOG__, tools);
    // Consume the chatlog so subsequent calls don't replay again
    delete win.__LDA_REPLAY_CHATLOG__;
    return replayService.streamAgent(
      messages,
      modelId,
      providerId,
      merge,
      reasoningEffort,
      agentContext,
      signal,
    );
  }

  // Create tools and filter based on agent context
  private buildToolsMap(merge: boolean, agentContext?: AgentContext) {
    const mergeDefault = this.settingsAdapter.get<boolean>("get_merged_content_default", true);
    const mergeBoth = this.settingsAdapter.get<boolean>("get_merged_content_both", false);
    const toolsMap = createTools({ merge, mergeDefault, mergeBoth });
    if (agentContext && agentContext.allowedTools) {
      const filtered = filterTools(toolsMap, agentContext.allowedTools);
      console.log("[VercelAIAdapter] Filtered tools to:", Object.keys(filtered));
      return filtered;
    }
    return toolsMap;
  }

  // Build messages with agent system prompt
  private resolveSystemPrompt(agentContext?: AgentContext): string | undefined {
    const systemPrompt = agentContext?.prompt;
    if (!systemPrompt) {
      return systemPrompt;
    }
    // Append cognitive forcing instructions; they only apply when evaluating.
    const promptWithForcing = systemPrompt + this.cognitiveForcingInstructions();
    console.log("[VercelAIAdapter] Added agent system prompt", promptWithForcing);
    return promptWithForcing;
  }

  private cognitiveForcingInstructions(): string {
    const suggestionAlternativesStr = this.settingsAdapter.get<string>(
      "cognitiveForcing_suggestionAlternatives",
      "1",
    );
    const suggestionAlternatives = parseInt(suggestionAlternativesStr, 10) || 1;
    const preCommitmentPrompt = this.settingsAdapter.get<boolean>(
      "cognitiveForcing_preCommitmentPrompt",
      false,
    );
    const counterargument = this.settingsAdapter.get<boolean>(
      "cognitiveForcing_counterargument",
      false,
    );

    if (!(suggestionAlternatives > 1 || preCommitmentPrompt || counterargument)) {
      return "";
    }

    const cognitiveForcingInstructions = getCognitiveForcingPrompt({
      suggestionAlternatives,
      preCommitmentPrompt,
      counterargument,
    });
    return `\n\n### COGNITIVE FORCING RULES (Apply these WHEN performing block evaluations):\n${cognitiveForcingInstructions}`;
  }

  async generateText(
    messages: Message[],
    modelId: string,
    providerId: string,
    signal?: AbortSignal,
  ): Promise<string> {
    console.log("[VercelAIAdapter] generateText called", { modelId, providerId });

    const model = this.modelFactory.getModel(modelId, providerId);
    const result = await generateText({
      model,
      ...mapPrompt(messages),
      abortSignal: signal,
    });

    return result.text;
  }

  async generateObject<T>(
    messages: Message[],
    schema: any,
    modelId: string,
    providerId: string,
    signal?: AbortSignal,
  ): Promise<T> {
    console.log("[VercelAIAdapter] generateObject called", { modelId, providerId });

    const model = this.modelFactory.getModel(modelId, providerId);
    const result = await generateObject({
      model,
      schema,
      ...mapPrompt(messages),
      abortSignal: signal,
    });

    return result.object as T;
  }

  dispose() {
    // No persistent resources currently, but added for consistency
  }
}
