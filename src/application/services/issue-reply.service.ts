import type { IAIService } from "../ports/ai-service";
import type { LogseqApi } from "../ports/logseq-ports";
import type { EvaluationReviewService } from "./evaluation-review.service";
import type {
  BlockEvaluation,
  CriterionResult,
  Issue,
  Suggestion,
  UserFeedback,
} from "../../domain/evaluation/entity";
import type { BlockEntity } from "@logseq/libs/dist/LSPlugin.user";
import type { ISettingsPort } from "../ports/settings-port";
import {
  IssueReplyResponseSchema,
  type ContextScope,
  type IssueReplyResponse,
} from "../../domain/evaluation/issue-reply.types";
import { ModelFactory } from "../../infra/ai/model-factory";

const REPLY_SYSTEM_PROMPT_HEADER = `You are a helpful collaborative AI evaluating a text block and discussing an issue found in it.
You MUST output valid JSON matching the schema provided, AND NOTHING ELSE.Do not use markdown blocks like \`\`\`json.

YOUR GOALS:
1. Address the user's latest message or change_proposal.
2. Be critical - support the user by having your opinion and honesty, and not through flattery.
3. If there are existing AI suggestions for this issue AND the user proposed a change (change_proposal), compare the user's proposal against the existing AI suggestions. What's better? What's worse?
4. Update the issue's suggestions if appropriate (e.g., if you agree the user's proposal is better, you should add it as a new suggestion or update an existing one).
5. If you need more Context, ask for it. 

REQUIRED JSON FORMAT:
{
  "answer": "Your text response to the user's message. (Required)",
  "suggestions": [ // Optional: list of changes to issue suggestions
    {
      "action": "add" | "update" | "remove",
      "index": 0, // 0-based index of suggestion to update or remove (optional for 'add')
      "suggestion": { // optional: new/updated Suggestion object
        "op": "replace" | "insert_before" | "insert_after" | "delete" | "rewrite_span" | "rewrite_global",
        "selector": { // REQUIRED object or null for global operations
           "type": "TextQuoteSelector",
           "exact": "string",
           "prefix": "string or null",
           "suffix": "string or null"
        },
        "proposed_text": "string or null",
        "rationale": "string",
        "status": "pending" | "accepted" | "dismissed" // MUST be one of these exact strings
      }
    }
  ],
  "status": "open" | "resolved" | "ignored", // Optional: update issue status
  "updated_description": "Optional: rewritten issue description",
  "counterargument": "Optional: add/update counterargument, or null to remove"
}


`;

type SuggestionMod = NonNullable<IssueReplyResponse["suggestions"]>[number];

export class IssueReplyService {
  private modelFactory = new ModelFactory();

  constructor(
    private aiService: IAIService,
    private logseq: LogseqApi,
    private evaluationReviewService: EvaluationReviewService,
    private settings: ISettingsPort,
  ) {}

  private getMainModelSettings(): { modelId: string; providerId: string } {
    const defaultModel = this.settings.get("model") as string;
    if (!defaultModel) {
      throw new Error("No main model configured in settings");
    }

    const providerId = "openai"; // Simplification, ModelFactory typically handles this better, but we can reuse the logic
    // We actually want the generateObject support.
    // But since IAIService doesn't expose generateObject natively, we might need to use Vercel AI SDK directly
    // OR ask the LLM to output JSON and parse it. Let's use standard JSON parsing via IAIService.generateText
    return { modelId: defaultModel, providerId };
  }

  async replyToIssue(
    blockUuid: string,
    criterionId: string,
    issueIdx: number,
    evaluationData: BlockEvaluation,
    contextScope: ContextScope,
  ): Promise<BlockEvaluation> {
    const { criterion, issue } = this.locateIssue(evaluationData, criterionId, issueIdx);

    // 1. Gather Context
    const block = await this.logseq.getBlock(blockUuid);
    if (!block) throw new Error("Block not found");

    const { documentContext, evaluationContext } = await this.buildContext(
      block,
      evaluationData,
      contextScope,
    );
    const conversationHistory = this.buildConversationHistory(issue);
    const systemPrompt = this.buildSystemPrompt(
      criterion,
      issue,
      block,
      documentContext,
      evaluationContext,
    );

    const messages: any[] = [{ role: "system", content: systemPrompt }, ...conversationHistory];

    // 2. Call LLM with native structured output
    const { modelId, providerId } = this.getMainModelSettings();

    // Use generateObject to enforce the Zod schema natively
    const parsed: IssueReplyResponse = await this.aiService.generateObject<IssueReplyResponse>(
      messages,
      IssueReplyResponseSchema,
      modelId,
      providerId,
    );

    const replyObject: IssueReplyResponse = parsed;

    // 4. Mutate Evaluation
    let updatedState: BlockEvaluation | null = null;
    await this.evaluationReviewService.mutateEvaluation(blockUuid, (ev) => {
      const targetIssue = this.locateMutableIssue(ev, criterionId, issueIdx);
      this.applyReplyToIssue(targetIssue, replyObject);

      updatedState = JSON.parse(JSON.stringify(ev)); // Capture synchronously mutated state
    });

    // 5. Return updated state immediately rather than trusting Logseq DB to return it synchronously
    if (updatedState) {
      return updatedState;
    }

    return this.fetchPersistedEvaluation(blockUuid);
  }

  private locateIssue(
    evaluationData: BlockEvaluation,
    criterionId: string,
    issueIdx: number,
  ): { criterion: CriterionResult; issue: Issue } {
    const criterion = evaluationData.results.find((r) => r.criterion_id === criterionId);
    if (!criterion || !criterion.issues || criterion.issues.length <= issueIdx) {
      throw new Error("Issue not found");
    }
    return { criterion, issue: criterion.issues[issueIdx] };
  }

  private async buildContext(
    block: BlockEntity,
    evaluationData: BlockEvaluation,
    contextScope: ContextScope,
  ): Promise<{ documentContext: string; evaluationContext: string }> {
    const documentContext = await this.buildDocumentContext(block, contextScope);
    const evaluationContext = this.buildEvaluationContext(evaluationData, contextScope);
    return { documentContext, evaluationContext };
  }

  private async buildDocumentContext(
    block: BlockEntity,
    contextScope: ContextScope,
  ): Promise<string> {
    if (contextScope.includeDocument && block.page?.id) {
      const pageBlocks = await this.logseq.getPageBlocksTree(String(block.page.id));
      if (pageBlocks) {
        return "\n\n--- DOCUMENT CONTEXT ---\n" + this.flattenBlocks(pageBlocks);
      }
    }
    return "";
  }

  private buildEvaluationContext(
    evaluationData: BlockEvaluation,
    contextScope: ContextScope,
  ): string {
    if (contextScope.includeEvaluation) {
      return "\n\n--- COMPLETE EVALUATION ---\n" + JSON.stringify(evaluationData, null, 2);
    }
    return "";
  }

  private buildConversationHistory(issue: Issue): Array<{ role: string; content: string }> {
    return (issue.user_feedback || []).map((fb) => ({
      role: fb.type === "ai_reply" ? "assistant" : "user",
      content: this.feedbackPrefix(fb.type) + fb.text,
    }));
  }

  private feedbackPrefix(type: UserFeedback["type"]): string {
    if (type === "change_proposal") return "[THE USER PROPOSED A SPECIFIC CHANGE]: ";
    if (type === "self_suggestion" || type === "self_assessment") {
      return "[USER PRE-COMMITMENT DATA]: ";
    }
    return "";
  }

  private buildSystemPrompt(
    criterion: CriterionResult,
    issue: Issue,
    block: BlockEntity,
    documentContext: string,
    evaluationContext: string,
  ): string {
    return `${REPLY_SYSTEM_PROMPT_HEADER}--- CURRENT ISSUE CONTEXT ---
Criterion: ${criterion.criterion_id}
Reasoning: ${criterion.reason}
Issue Description: ${issue.description}
Current Suggestions: ${JSON.stringify(issue.suggestions || [])}
Current Status: ${issue.status || "open"}

--- BLOCK CONTENT ---
${block.content}
${documentContext}
${evaluationContext}
        `;
  }

  private locateMutableIssue(
    ev: BlockEvaluation,
    criterionId: string,
    issueIdx: number,
  ): Issue {
    const r = ev.results.find((res) => res.criterion_id === criterionId);
    if (!r || !r.issues || !r.issues[issueIdx]) {
      throw new Error("Invalid issue reference during mutation");
    }
    return r.issues[issueIdx];
  }

  private applyReplyToIssue(targetIssue: Issue, replyObject: IssueReplyResponse): void {
    this.appendAiReply(targetIssue, replyObject.answer);
    this.applyReplyFields(targetIssue, replyObject);
    if (replyObject.suggestions) {
      this.applySuggestionMods(targetIssue, replyObject.suggestions);
    }
  }

  private appendAiReply(targetIssue: Issue, answer: string): void {
    if (!targetIssue.user_feedback) targetIssue.user_feedback = [];
    targetIssue.user_feedback.push({
      type: "ai_reply",
      text: answer,
      created_at: new Date().toISOString(),
    });
  }

  private applyReplyFields(targetIssue: Issue, replyObject: IssueReplyResponse): void {
    if (replyObject.status) targetIssue.status = replyObject.status;
    if (replyObject.updated_description) targetIssue.description = replyObject.updated_description;
    if (replyObject.counterargument !== undefined)
      targetIssue.counterargument = replyObject.counterargument || undefined;
  }

  private applySuggestionMods(targetIssue: Issue, mods: SuggestionMod[]): void {
    if (!targetIssue.suggestions) targetIssue.suggestions = [];
    const suggestions = targetIssue.suggestions;
    for (const mod of mods) {
      this.applySuggestionMod(suggestions, mod);
    }
  }

  private applySuggestionMod(suggestions: Suggestion[], mod: SuggestionMod): void {
    if (mod.action === "add") this.addSuggestionMod(suggestions, mod);
    else if (mod.action === "update") this.updateSuggestionMod(suggestions, mod);
    else if (mod.action === "remove") this.removeSuggestionMod(suggestions, mod);
  }

  private addSuggestionMod(suggestions: Suggestion[], mod: SuggestionMod): void {
    if (mod.suggestion) {
      suggestions.push({
        ...mod.suggestion,
        status: mod.suggestion.status ?? undefined,
      });
    }
  }

  private updateSuggestionMod(suggestions: Suggestion[], mod: SuggestionMod): void {
    if (typeof mod.index === "number" && suggestions[mod.index] && mod.suggestion) {
      suggestions[mod.index] = {
        ...mod.suggestion,
        status: mod.suggestion.status ?? undefined,
      };
    }
  }

  private removeSuggestionMod(suggestions: Suggestion[], mod: SuggestionMod): void {
    if (typeof mod.index === "number") {
      suggestions.splice(mod.index, 1);
    }
  }

  private async fetchPersistedEvaluation(blockUuid: string): Promise<BlockEvaluation> {
    const updatedBlock = await this.logseq.getBlock(blockUuid);
    const evalString =
      updatedBlock?.properties?.["logseq-doc-agent.evaluation"] ||
      updatedBlock?.properties?.["evaluation"] ||
      updatedBlock?.properties?.["logseqDocAgent.evaluation"];
    return typeof evalString === "string" ? JSON.parse(evalString) : evalString;
  }

  private flattenBlocks(blocks: any[]): string {
    let result = "";
    for (const block of blocks) {
      result += block.content + "\n";
      if (block.children && block.children.length > 0) {
        result += this.flattenBlocks(block.children);
      }
    }
    return result;
  }
}
