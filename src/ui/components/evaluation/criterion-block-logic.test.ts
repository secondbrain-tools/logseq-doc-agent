import { describe, expect, it } from "vitest";
import type { Issue } from "../../../domain/evaluation/entity";
import {
  chevronIcon,
  confidenceBadgeClass,
  flaggedImpact,
  hasDoneFeedback,
  impactBadgeLetter,
  impactTitle,
} from "./criterion-block-logic";

function issue(partial: Partial<Issue>): Issue {
  return { description: "test issue", impact: "low", ...partial };
}

describe("confidenceBadgeClass", () => {
  it("flags low confidence", () => {
    expect(confidenceBadgeClass(59)).toBe("lda-confidence-low");
  });

  it("leaves medium and high confidence unflagged", () => {
    expect(confidenceBadgeClass(60)).toBe("");
    expect(confidenceBadgeClass(100)).toBe("");
  });

  it("handles missing confidence", () => {
    expect(confidenceBadgeClass(undefined)).toBe("");
  });
});

describe("hasDoneFeedback", () => {
  it("detects done feedback", () => {
    expect(hasDoneFeedback(issue({ user_feedback: [{ type: "done", text: "", created_at: "" }] }))).toBe(true);
  });

  it("ignores other feedback types", () => {
    expect(hasDoneFeedback(issue({ user_feedback: [{ type: "reply", text: "", created_at: "" }] }))).toBe(false);
  });

  it("is false without feedback", () => {
    expect(hasDoneFeedback(issue({}))).toBe(false);
  });
});

describe("flaggedImpact", () => {
  it("flags high and medium impact", () => {
    expect(flaggedImpact(issue({ impact: "high" }))).toBe("high");
    expect(flaggedImpact(issue({ impact: "medium" }))).toBe("medium");
  });

  it("does not flag low impact", () => {
    expect(flaggedImpact(issue({ impact: "low" }))).toBeUndefined();
  });
});

describe("impactTitle", () => {
  it("maps impact levels to labels", () => {
    expect(impactTitle("high")).toBe("High Impact");
    expect(impactTitle("medium")).toBe("Medium Impact");
  });
});

describe("impactBadgeLetter", () => {
  it("maps impact levels to badge letters", () => {
    expect(impactBadgeLetter("high")).toBe("H");
    expect(impactBadgeLetter("medium")).toBe("M");
  });
});

describe("chevronIcon", () => {
  it("returns the down chevron when expanded and the right one when collapsed", () => {
    expect(chevronIcon(true)).not.toBe(chevronIcon(false));
  });
});
