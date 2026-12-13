import type { BlockEntity } from "@logseq/libs/dist/LSPlugin.user";
import type { LogseqApi } from "../../application/ports/logseq-ports";
import {
  LDA_EVALUATION_PROPERTY,
  LDA_EVALUATION_PROPERTY_CAMEL,
} from "../../domain/logseq/properties";
import type {
  BlockEvaluation,
  CriterionResult,
  Issue,
  UserFeedback,
} from "../../domain/evaluation/entity";

/**
 * Short property key Logseq uses when it parses `logseq-doc-agent.evaluation:: ...`
 * into the block's properties object.
 */
const SHORT_EVALUATION_KEY = LDA_EVALUATION_PROPERTY.replace("logseq-doc-agent.", "");

/**
 * Criterion or issue that can carry user feedback.
 */
interface FeedbackCarrier {
  user_feedback?: UserFeedback[];
}

/**
 * Picks the evaluation value from a block's parsed properties, trying the
 * short key, the full key, and the camelCase variant.
 */
export function pickEvaluationValue(properties: Record<string, unknown>): unknown {
  return (
    properties[SHORT_EVALUATION_KEY] ||
    properties[LDA_EVALUATION_PROPERTY] ||
    properties[LDA_EVALUATION_PROPERTY_CAMEL]
  );
}

/**
 * Finds a criterion result by its criterion id, or throws.
 */
export function findCriterion(evaluation: BlockEvaluation, criterionId: string): CriterionResult {
  const criterion = evaluation.results.find((r) => r.criterion_id === criterionId);
  if (!criterion) {
    throw new Error(`Criterion ${criterionId} not found in evaluation`);
  }
  return criterion;
}

/**
 * Finds an issue by index within a criterion, or throws.
 */
export function findIssue(criterion: CriterionResult, issueIdx: number, criterionId: string): Issue {
  const issue = criterion.issues?.[issueIdx];
  if (!issue) {
    throw new Error(`Issue at index ${issueIdx} not found in criterion ${criterionId}`);
  }
  return issue;
}

/**
 * Appends a feedback item, creating the feedback list if it is missing.
 */
function pushFeedback(target: FeedbackCarrier, feedback: UserFeedback): void {
  if (!target.user_feedback) target.user_feedback = [];
  target.user_feedback.push(feedback);
}

export class EvaluationReviewService {
  constructor(private readonly logseq: LogseqApi) {}

  /**
   * Adds a user feedback item to a specific criterion or issue within a block's evaluation.
   */
  async addFeedback(
    blockUuid: string,
    criterionId: string,
    feedback: UserFeedback,
    issueIdx?: number,
  ): Promise<void> {
    await this.mutateEvaluation(blockUuid, (evaluation) => {
      const criterion = findCriterion(evaluation, criterionId);
      if (typeof issueIdx === "number") {
        // Issue-level feedback
        pushFeedback(findIssue(criterion, issueIdx, criterionId), feedback);
      } else {
        // Criterion-level feedback (e.g. pre-commitment score/suggestion)
        pushFeedback(criterion, feedback);
      }
    });
  }

  /**
   * Deletes a user feedback item from a specific criterion or issue.
   */
  async deleteFeedback(
    blockUuid: string,
    criterionId: string,
    feedbackIdx: number,
    issueIdx?: number,
  ): Promise<void> {
    await this.mutateEvaluation(blockUuid, (evaluation) => {
      const criterion = findCriterion(evaluation, criterionId);
      if (typeof issueIdx === "number") {
        // Issue-level feedback
        findIssue(criterion, issueIdx, criterionId).user_feedback?.splice(feedbackIdx, 1);
      } else {
        // Criterion-level feedback
        criterion.user_feedback?.splice(feedbackIdx, 1);
      }
    });
  }

  /**
   * Internal helper to read, modify, and write back the evaluation property.
   */
  public async mutateEvaluation(
    blockUuid: string,
    mutator: (evaluation: BlockEvaluation) => void,
  ): Promise<void> {
    const block = await this.logseq.getBlock(blockUuid);
    if (!block) throw new Error(`Block ${blockUuid} not found`);

    const evaluation = this.parseEvaluation(blockUuid, this.readEvaluationProperty(blockUuid, block));
    mutator(evaluation);

    await this.logseq.upsertBlockProperty(
      blockUuid,
      LDA_EVALUATION_PROPERTY,
      JSON.stringify(evaluation),
    );
  }

  /**
   * Reads the evaluation property from a block or throws when it is missing.
   */
  private readEvaluationProperty(blockUuid: string, block: BlockEntity): unknown {
    const evalString = pickEvaluationValue(block.properties ?? {});

    if (!evalString) {
      throw new Error(
        `Block ${blockUuid} has no evaluation property. Looked for: ${LDA_EVALUATION_PROPERTY_CAMEL}`,
      );
    }
    return evalString;
  }

  /**
   * Parses the evaluation property: JSON strings are parsed, objects pass through.
   */
  private parseEvaluation(blockUuid: string, evalString: unknown): BlockEvaluation {
    if (typeof evalString === "string") {
      return this.parseEvaluationJson(blockUuid, evalString);
    }
    return evalString as BlockEvaluation;
  }

  private parseEvaluationJson(blockUuid: string, jsonString: string): BlockEvaluation {
    try {
      return JSON.parse(jsonString);
    } catch (e) {
      throw new Error(`Failed to parse evaluation JSON for block ${blockUuid}`);
    }
  }
}
