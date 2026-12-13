import type { ResponseSection } from "../../util/message-bubble.sections";

/** Class list for the section element. */
export function sectionClass(section: ResponseSection): string {
  const base = `lda-response-section lda-response-section--level-${section.level}`;
  return section.level === 0 ? `${base} lda-response-section--intro` : base;
}

/** Aria/title label for the collapse toggle button. */
export function toggleLabel(isCollapsed: boolean, headingText?: string): string {
  const name = headingText || "section";
  return isCollapsed ? `Expand ${name}` : `Collapse ${name}`;
}
