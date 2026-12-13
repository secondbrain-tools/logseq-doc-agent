/**
 * Pure decision helpers for ChatInputArea.
 * Extracted for testability — no DOM or component state dependencies.
 * Each function computes a decision (discriminator) that the component
 * then applies to its own reactive state, keeping event handlers thin.
 */

// --- Context picker triggers ---

type ContextPickerMode = "page" | "block";

export const CONTEXT_TRIGGERS: Record<ContextPickerMode, { open: string; close: string }> = {
  page: { open: "[[", close: "]]" },
  block: { open: "((", close: "))" },
};

const BRACKET_MODES: Record<string, ContextPickerMode> = { "[": "page", "(": "block" };

// --- Picker filter updates (applied while a picker overlay is open) ---

export type PromptFilterUpdate = { action: "close" } | { action: "filter"; filter: string };

export type ContextFilterUpdate = { action: "close" } | { action: "filter"; filter: string };

/**
 * Outcome of an input change while the prompt picker is open: either the
 * picker closes, or the typed text becomes the new prompt filter.
 */
export function resolvePromptFilterUpdate(
  inputText: string,
  cursor: number,
): PromptFilterUpdate {
  const lastSlash = inputText.lastIndexOf("/");
  if (lastSlash === -1 || cursor <= lastSlash) return { action: "close" };
  const filter = inputText.substring(lastSlash + 1, cursor);
  if (filter.includes(" ")) return { action: "close" };
  return { action: "filter", filter };
}

/**
 * Outcome of an input change while the context picker is open: either the
 * picker closes, or the typed text becomes the new context filter.
 */
export function resolveContextFilterUpdate(
  inputText: string,
  cursor: number,
  mode: ContextPickerMode,
): ContextFilterUpdate {
  const { open, close } = CONTEXT_TRIGGERS[mode];
  const lastTrigger = inputText.lastIndexOf(open);
  if (lastTrigger === -1 || cursor <= lastTrigger + 1) return { action: "close" };
  const filter = inputText.substring(lastTrigger + 2, cursor);
  if (filter.includes(close)) return { action: "close" };
  return { action: "filter", filter };
}

// --- Picker trigger keys ---

/** True when "/" was typed at the very start of the input or after whitespace. */
export function resolveSlashTrigger(inputText: string, cursor: number): boolean {
  return isWordBoundaryChar(cursor > 0 ? inputText[cursor - 1] : undefined);
}

function isWordBoundaryChar(ch: string | undefined): boolean {
  return ch === undefined || ch === " " || ch === "\n";
}

/**
 * Picker mode to open for a bracket key press: the press must repeat the
 * preceding bracket ("[[" or "((") at the start of the input or after
 * whitespace. Returns null when the press must not trigger the picker.
 */
export function resolveBracketTrigger(
  inputText: string,
  key: string,
  cursor: number,
): ContextPickerMode | null {
  const mode = BRACKET_MODES[key];
  if (!mode || cursor <= 0 || inputText[cursor - 1] !== key) return null;
  return isWordBoundaryChar(inputText[cursor - 2]) ? mode : null;
}

// --- Key dispatch ---

export type KeyAction = "slash" | "bracket" | "search" | "expand" | "escape" | "enter";

interface KeyEventShape {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

/**
 * Resolves a textarea keydown to the single action it should perform
 * (picker triggers first, then modifier shortcuts, then simple keys),
 * or null when the key needs no handling.
 */
export function resolveKeyAction(e: KeyEventShape, isExpanded: boolean): KeyAction | null {
  return resolveTextTriggerAction(e.key)
    ?? resolveModifierShortcutAction(e, isExpanded)
    ?? resolveSimpleKeyAction(e.key);
}

function resolveTextTriggerAction(key: string): "slash" | "bracket" | null {
  if (key === "/") return "slash";
  return key === "[" || key === "(" ? "bracket" : null;
}

function resolveModifierShortcutAction(
  e: KeyEventShape,
  isExpanded: boolean,
): "search" | "expand" | null {
  if (isSearchShortcut(e) && isExpanded) return "search";
  return isExpandShortcut(e) ? "expand" : null;
}

function isSearchShortcut(e: KeyEventShape): boolean {
  return (e.ctrlKey || e.metaKey) && e.key === "f";
}

function isExpandShortcut(e: KeyEventShape): boolean {
  return e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown");
}

function resolveSimpleKeyAction(key: string): "escape" | "enter" | null {
  if (key === "Escape") return "escape";
  return key === "Enter" ? "enter" : null;
}

// --- Propagation stop ---

const PROPAGATION_STOP_KEYS: Record<string, true> = {
  ArrowUp: true,
  ArrowDown: true,
  ArrowLeft: true,
  ArrowRight: true,
  Backspace: true,
  Delete: true,
  PageUp: true,
  PageDown: true,
  " ": true,
};

/**
 * True for navigation keys (which Logseq must not hijack) and Space
 * (which would bubble to the ChatModal backdrop and close it).
 */
export function shouldStopKeyPropagation(key: string): boolean {
  return PROPAGATION_STOP_KEYS[key] === true;
}

// --- Expand / selection restore ---

/**
 * Restores a saved selection range on the target textarea. No-ops when
 * either offset is missing and warns (without throwing) when the browser
 * rejects the range.
 */
export function tryRestoreSelection(
  target: HTMLTextAreaElement,
  start?: number,
  end?: number,
): void {
  if (typeof start !== "number" || typeof end !== "number") return;
  try {
    target.setSelectionRange(start, end);
  } catch (err) {
    console.warn("[UI] Failed to restore selection range", err);
  }
}

// --- Cursor-anchored picker position (expanded editor) ---

interface PickerPosition {
  top: number;
  left: number;
}

export function readCssNumber(
  style: CSSStyleDeclaration,
  prop: "lineHeight" | "paddingTop" | "paddingLeft" | "fontSize",
  fallback: number,
): number {
  return parseFloat(style[prop]) || fallback;
}

/**
 * Computes the popover position anchored at the given text line/column of
 * the expanded textarea, clamped so the popover stays inside the textarea
 * bounds.
 */
export function computePickerPosition(
  style: CSSStyleDeclaration,
  el: { scrollTop: number; scrollLeft: number; clientHeight: number; clientWidth: number },
  lineNum: number,
  colNum: number,
): PickerPosition {
  const lineHeight = readCssNumber(style, "lineHeight", 24);
  const paddingTop = readCssNumber(style, "paddingTop", 8);
  const paddingLeft = readCssNumber(style, "paddingLeft", 8);
  // Rough char width for proportional fonts: 55% of font size
  const charWidth = readCssNumber(style, "fontSize", 16) * 0.55;

  const rawTop = paddingTop + lineNum * lineHeight - el.scrollTop + lineHeight + 16;
  const rawLeft = paddingLeft + colNum * charWidth - el.scrollLeft;

  return {
    top: Math.max(0, Math.min(rawTop, el.clientHeight - 250)),
    left: Math.max(0, Math.min(rawLeft, el.clientWidth - 260)),
  };
}

// --- PageUp / PageDown scrolling (expanded editor) ---

export function isPageKey(e: { key: string }): boolean {
  return e.key === "PageUp" || e.key === "PageDown";
}

interface PageScrollUpdate {
  scrollTop: number;
  selectionOffset: number;
}

/** Character offset of the start of the given line (0 for the first line or negative indexes). */
export function charOffsetAtLineStart(text: string, lineIndex: number): number {
  if (lineIndex <= 0) return 0;
  return text.split("\n").slice(0, lineIndex).join("\n").length;
}

/**
 * Scroll position and target line offset for a PageUp/PageDown press,
 * moving the viewport by whole pages and the cursor to the line start
 * one page away (clamped to the first/last line).
 */
export function resolvePageScroll(
  text: string,
  cursor: number,
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  lineHeight: number,
  direction: "up" | "down",
): PageScrollUpdate {
  const linesPerPage = Math.max(1, Math.floor(clientHeight / lineHeight));
  const lineIndex = text.substring(0, cursor).split("\n").length - 1;
  const lineCount = text.split("\n").length;

  if (direction === "down") {
    return {
      scrollTop: Math.min(scrollTop + clientHeight, scrollHeight - clientHeight),
      selectionOffset: charOffsetAtLineStart(
        text,
        Math.min(lineIndex + linesPerPage, lineCount - 1),
      ),
    };
  }
  return {
    scrollTop: Math.max(scrollTop - clientHeight, 0),
    selectionOffset: charOffsetAtLineStart(text, Math.max(lineIndex - linesPerPage, 0)),
  };
}
