import { describe, expect, it } from "vitest";
import { findCriterion, findIssue, pickEvaluationValue } from "./evaluation-review.service";
import type { BlockEvaluation, Issue } from "../../domain/evaluation/entity";

const issue: Issue = { description: "typo in intro", impact: "low", status: "open" };

const evaluation: BlockEvaluation = {
  results: [
    {
      criterion_id: "clarity",
      category: null,
      score: 4,
      reason: "solid",
      issues: [issue],
    },
  ],
  summary: null,
};

describe("pickEvaluationValue", () => {
  it("prefers the short property key over full and camelCase keys", () => {
    const value = { text: "short" };
    expect(
      pickEvaluationValue({
        evaluation: value,
        "logseq-doc-agent.evaluation": "full",
        "logseqDocAgent.evaluation": "camel",
      }),
    ).toBe(value);
  });

  it("falls back to the full key, then the camelCase key", () => {
    expect(pickEvaluationValue({ "logseq-doc-agent.evaluation": "full" })).toBe("full");
    expect(pickEvaluationValue({ "logseqDocAgent.evaluation": "camel" })).toBe("camel");
  });

  it("returns undefined when no key is present", () => {
    expect(pickEvaluationValue({})).toBeUndefined();
  });
});

describe("findCriterion", () => {
  it("returns the criterion with a matching id", () => {
    expect(findCriterion(evaluation, "clarity").reason).toBe("solid");
  });

  it("throws for an unknown criterion id", () => {
    expect(() => findCriterion(evaluation, "missing")).toThrow(
      "Criterion missing not found in evaluation",
    );
  });
});

describe("findIssue", () => {
  it("returns the issue at the given index", () => {
    expect(findIssue(evaluation.results[0], 0, "clarity").description).toBe("typo in intro");
  });

  it("throws when the index is out of range", () => {
    expect(() => findIssue(evaluation.results[0], 3, "clarity")).toThrow(
      "Issue at index 3 not found in criterion clarity",
    );
  });

  it("throws when the criterion has no issues", () => {
    const criterion = { ...evaluation.results[0], issues: undefined };
    expect(() => findIssue(criterion, 0, "clarity")).toThrow(
      "Issue at index 0 not found in criterion clarity",
    );
  });
});
