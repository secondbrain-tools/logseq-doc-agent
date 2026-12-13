import { describe, expect, it } from "vitest";
import type { ResponseSection } from "../../util/message-bubble.sections";
import { sectionClass, toggleLabel } from "./response-section-logic";

function section(overrides: Partial<ResponseSection>): ResponseSection {
  return {
    key: "k",
    level: 1,
    isCollapsible: true,
    headingText: "Details",
    headingHtml: "<h2>Details</h2>",
    bodyHtml: "",
    children: [],
    ...overrides,
  } as ResponseSection;
}

describe("sectionClass", () => {
  it("marks level 0 as intro", () => {
    expect(sectionClass(section({ level: 0 }))).toBe(
      "lda-response-section lda-response-section--level-0 lda-response-section--intro",
    );
  });

  it("only carries the level class otherwise", () => {
    expect(sectionClass(section({ level: 2 }))).toBe(
      "lda-response-section lda-response-section--level-2",
    );
  });
});

describe("toggleLabel", () => {
  it("expands when collapsed", () => {
    expect(toggleLabel(true, "Details")).toBe("Expand Details");
  });

  it("collapses when expanded", () => {
    expect(toggleLabel(false, "Details")).toBe("Collapse Details");
  });

  it("falls back to a generic section name", () => {
    expect(toggleLabel(true, undefined)).toBe("Expand section");
    expect(toggleLabel(true, "")).toBe("Expand section");
  });
});
