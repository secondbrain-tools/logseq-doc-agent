import { describe, expect, it } from "vitest";
import type { BlockEvaluation, Issue, Suggestion } from "../../../domain/evaluation/entity";
import {
  isIssueDone,
  findDoneFeedbackIdx,
  hasChangeProposal,
  planDoneToggle,
  nextSuggestionPreview,
  feedbackTypeLabel,
  feedbackPlaceholder,
  feedbackSubmitLabel,
  visibleFeedback,
  locateSuggestion,
} from "./evaluation-review-logic";

// Test fixtures only cover the fields the helpers read; the full zod schema is
// irrelevant here.
function issue(partial: Partial<Issue>): Issue {
  return { description: "d", status: "open", ...partial } as unknown as Issue;
}

function suggestion(partial: Partial<Suggestion>): Suggestion {
  return { rationale: "r", status: "pending", ...partial } as unknown as Suggestion;
}

describe("isIssueDone", () => {
  it("is true for resolved status", () => {
    expect(isIssueDone(issue({ status: "resolved" }))).toBe(true);
  });

  it("is true with legacy done feedback even when open", () => {
    expect(
      isIssueDone(issue({ user_feedback: [{ type: "done", text: "x", created_at: "t" }] as unknown as Issue["user_feedback"] })),
    ).toBe(true);
  });

  it("is false for an open issue without done feedback", () => {
    expect(isIssueDone(issue({ status: "open" }))).toBe(false);
  });

  it("is false for undefined issue", () => {
    expect(isIssueDone(undefined)).toBe(false);
  });
});

describe("findDoneFeedbackIdx", () => {
  it("returns the index of the done feedback", () => {
    const fbs = [
      { type: "reply", text: "a", created_at: "t" },
      { type: "done", text: "b", created_at: "t" },
    ];
    expect(findDoneFeedbackIdx(issue({ user_feedback: fbs as unknown as Issue["user_feedback"] }))).toBe(1);
  });

  it("returns -1 when absent", () => {
    expect(findDoneFeedbackIdx(issue({ status: "open" }))).toBe(-1);
    expect(findDoneFeedbackIdx(undefined)).toBe(-1);
  });
});

describe("hasChangeProposal", () => {
  it("detects change_proposal feedback", () => {
    const fbs = [{ type: "change_proposal", text: "a", created_at: "t" }];
    expect(hasChangeProposal(issue({ user_feedback: fbs as unknown as Issue["user_feedback"] }))).toBe(true);
  });

  it("is false without feedback", () => {
    expect(hasChangeProposal(issue({ status: "open" }))).toBe(false);
  });
});

describe("planDoneToggle", () => {
  it("resolves an open, not-done issue", () => {
    expect(planDoneToggle(issue({ status: "open" }), false, -1)).toBe("resolve");
  });

  it("reopens a resolved issue without legacy done feedback", () => {
    expect(planDoneToggle(issue({ status: "resolved" }), false, -1)).toBe("reopen");
  });

  it("reopens an ignored issue", () => {
    expect(planDoneToggle(issue({ status: "ignored" }), false, -1)).toBe("reopen");
  });

  it("reopens and cleans legacy done feedback", () => {
    expect(planDoneToggle(issue({ status: "open" }), true, 2)).toBe("reopenAndClean");
  });

  it("reopens when isDone but no done feedback index", () => {
    expect(planDoneToggle(issue({ status: "open" }), true, -1)).toBe("reopen");
  });
});

describe("nextSuggestionPreview", () => {
  it("deselects when clicking the active suggestion", () => {
    expect(nextSuggestionPreview(1, 1)).toBeNull();
  });

  it("selects a different suggestion", () => {
    expect(nextSuggestionPreview(1, 3)).toBe(3);
    expect(nextSuggestionPreview(null, 3)).toBe(3);
  });
});

describe("feedback labels", () => {
  it("labels ai_reply with robot emoji", () => {
    expect(feedbackTypeLabel("ai_reply")).toBe("🤖 AI Reply");
  });

  it("humanizes other types", () => {
    expect(feedbackTypeLabel("change_proposal")).toBe("change proposal");
  });

  it("has distinct placeholders and submit labels per input type", () => {
    expect(feedbackPlaceholder("reply")).toBe("Add your reply (sends to AI)...");
    expect(feedbackPlaceholder("change_proposal")).toBe("What would you change?");
    expect(feedbackSubmitLabel("reply")).toBe("Send to AI");
    expect(feedbackSubmitLabel("change_proposal")).toBe("Save Proposal");
  });
});

describe("visibleFeedback", () => {
  it("filters done feedback but keeps original indices", () => {
    const fbs = [
      { type: "reply", text: "keep", created_at: "t1" },
      { type: "done", text: "drop", created_at: "t2" },
      { type: "change_proposal", text: "also keep", created_at: "t3" },
    ];
    const visible = visibleFeedback(issue({ user_feedback: fbs as unknown as Issue["user_feedback"] }));
    expect(visible.map((v) => [v.i, v.fb.text])).toEqual([
      [0, "keep"],
      [2, "also keep"],
    ]);
  });

  it("returns empty for undefined feedback", () => {
    expect(visibleFeedback(issue({ status: "open" }))).toEqual([]);
    expect(visibleFeedback(undefined)).toEqual([]);
  });
});

describe("locateSuggestion", () => {
  function evaluationWithSuggestion(
    criterionId: string,
    issueIdx: number,
    suggestionIdx: number,
  ): BlockEvaluation {
    return {
      results: [
        {
          criterion_id: criterionId,
          issues: [
            { description: "d", status: "open", suggestions: [suggestion({}), suggestion({})] },
          ],
        },
      ],
    } as unknown as BlockEvaluation;
  }

  it("finds the suggestion at the given path", () => {
    const found = locateSuggestion(evaluationWithSuggestion("c1", 0, 1), "c1", 0, 1);
    expect(found).not.toBeNull();
  });

  it("returns null for a wrong criterion id", () => {
    expect(locateSuggestion(evaluationWithSuggestion("c1", 0, 0), "c2", 0, 0)).toBeNull();
  });

  it("returns null for out-of-range issue or suggestion indices", () => {
    expect(locateSuggestion(evaluationWithSuggestion("c1", 0, 0), "c1", 5, 0)).toBeNull();
    expect(locateSuggestion(evaluationWithSuggestion("c1", 0, 0), "c1", 0, 5)).toBeNull();
  });
});
