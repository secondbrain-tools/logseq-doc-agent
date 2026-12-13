import { describe, it, expect, vi, afterEach } from "vitest";
import {
  charOffsetAtLineStart,
  computePickerPosition,
  isPageKey,
  readCssNumber,
  resolveBracketTrigger,
  resolveContextFilterUpdate,
  resolveKeyAction,
  resolvePageScroll,
  resolvePromptFilterUpdate,
  resolveSlashTrigger,
  shouldStopKeyPropagation,
  tryRestoreSelection,
} from "./chat-input-area.utils";

const key = (overrides: Partial<KeyboardEvent> = {}): KeyboardEvent =>
  ({ key: "", ctrlKey: false, metaKey: false, altKey: false, ...overrides }) as KeyboardEvent;

const styleOf = (partial: Record<string, string>): CSSStyleDeclaration =>
  partial as unknown as CSSStyleDeclaration;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("resolvePromptFilterUpdate", () => {
  it("closes when there is no slash trigger", () => {
    expect(resolvePromptFilterUpdate("hello world", 11)).toEqual({ action: "close" });
  });

  it("closes when the cursor sits at or before the slash", () => {
    expect(resolvePromptFilterUpdate("/abc", 0)).toEqual({ action: "close" });
    expect(resolvePromptFilterUpdate("a /abc", 1)).toEqual({ action: "close" });
  });

  it("extracts the typed filter after the slash", () => {
    expect(resolvePromptFilterUpdate("hello /pro", 10)).toEqual({ action: "filter", filter: "pro" });
    expect(resolvePromptFilterUpdate("/abc", 1)).toEqual({ action: "filter", filter: "" });
  });

  it("closes once the filter contains a space", () => {
    expect(resolvePromptFilterUpdate("/a b", 4)).toEqual({ action: "close" });
  });
});

describe("resolveContextFilterUpdate", () => {
  it("closes when there is no trigger", () => {
    expect(resolveContextFilterUpdate("hello", 5, "page")).toEqual({ action: "close" });
    expect(resolveContextFilterUpdate("hello", 5, "block")).toEqual({ action: "close" });
  });

  it("closes when the cursor sits right after the trigger", () => {
    expect(resolveContextFilterUpdate("[[", 1, "page")).toEqual({ action: "close" });
    expect(resolveContextFilterUpdate("((x", 1, "block")).toEqual({ action: "close" });
  });

  it("proceeds with an empty filter at the first filter position", () => {
    expect(resolveContextFilterUpdate("((x", 2, "block")).toEqual({ action: "filter", filter: "" });
  });

  it("extracts the typed filter after the trigger", () => {
    expect(resolveContextFilterUpdate("[[my pa", 7, "page")).toEqual({
      action: "filter",
      filter: "my pa",
    });
    expect(resolveContextFilterUpdate("((my bl", 7, "block")).toEqual({
      action: "filter",
      filter: "my bl",
    });
  });

  it("closes once the typed text contains the closing tag", () => {
    expect(resolveContextFilterUpdate("[[a]]b", 6, "page")).toEqual({ action: "close" });
    expect(resolveContextFilterUpdate("((a))b", 6, "block")).toEqual({ action: "close" });
  });
});

describe("resolveSlashTrigger", () => {
  it("opens at the very start of the input", () => {
    expect(resolveSlashTrigger("", 0)).toBe(true);
    expect(resolveSlashTrigger("abc", 0)).toBe(true);
  });

  it("opens after whitespace", () => {
    expect(resolveSlashTrigger("a bc", 2)).toBe(true);
    expect(resolveSlashTrigger("a\nbc", 2)).toBe(true);
  });

  it("does not open mid-word", () => {
    expect(resolveSlashTrigger("abc", 2)).toBe(false);
  });
});

describe("resolveBracketTrigger", () => {
  it("opens page mode when [ repeats at a word boundary", () => {
    expect(resolveBracketTrigger("[", "[", 1)).toBe("page");
    expect(resolveBracketTrigger(" [", "[", 2)).toBe("page");
    expect(resolveBracketTrigger("\n[", "[", 2)).toBe("page");
  });

  it("opens block mode when ( repeats at a word boundary", () => {
    expect(resolveBracketTrigger("(", "(", 1)).toBe("block");
    expect(resolveBracketTrigger(" (", "(", 2)).toBe("block");
  });

  it("returns null mid-word", () => {
    expect(resolveBracketTrigger("a[", "[", 2)).toBeNull();
    expect(resolveBracketTrigger("[[", "[", 2)).toBeNull();
    expect(resolveBracketTrigger("a(", "(", 2)).toBeNull();
  });

  it("returns null when the pressed key is not a bracket or does not repeat", () => {
    expect(resolveBracketTrigger("[", "(", 1)).toBeNull();
    expect(resolveBracketTrigger("x", "x", 1)).toBeNull();
    expect(resolveBracketTrigger("a", "[", 0)).toBeNull();
  });
});

describe("resolveKeyAction", () => {
  it("resolves picker trigger keys first", () => {
    expect(resolveKeyAction(key({ key: "/" }), false)).toBe("slash");
    expect(resolveKeyAction(key({ key: "[" }), false)).toBe("bracket");
    expect(resolveKeyAction(key({ key: "(" }), true)).toBe("bracket");
  });

  it("resolves the search shortcut only when expanded", () => {
    expect(resolveKeyAction(key({ key: "f", ctrlKey: true }), true)).toBe("search");
    expect(resolveKeyAction(key({ key: "f", metaKey: true }), true)).toBe("search");
    expect(resolveKeyAction(key({ key: "f", ctrlKey: true }), false)).toBeNull();
  });

  it("resolves the expand shortcut for Alt+ArrowUp/Down", () => {
    expect(resolveKeyAction(key({ key: "ArrowUp", altKey: true }), false)).toBe("expand");
    expect(resolveKeyAction(key({ key: "ArrowDown", altKey: true }), false)).toBe("expand");
    expect(resolveKeyAction(key({ key: "ArrowLeft", altKey: true }), false)).toBeNull();
  });

  it("resolves simple keys", () => {
    expect(resolveKeyAction(key({ key: "Escape" }), false)).toBe("escape");
    expect(resolveKeyAction(key({ key: "Enter" }), false)).toBe("enter");
  });

  it("returns null for unhandled keys", () => {
    expect(resolveKeyAction(key({ key: "a" }), false)).toBeNull();
    expect(resolveKeyAction(key({ key: "ArrowUp" }), false)).toBeNull();
  });
});

describe("shouldStopKeyPropagation", () => {
  it("stops navigation keys and Space", () => {
    expect(shouldStopKeyPropagation("ArrowUp")).toBe(true);
    expect(shouldStopKeyPropagation("Backspace")).toBe(true);
    expect(shouldStopKeyPropagation("Delete")).toBe(true);
    expect(shouldStopKeyPropagation("PageDown")).toBe(true);
    expect(shouldStopKeyPropagation(" ")).toBe(true);
  });

  it("lets other keys bubble", () => {
    expect(shouldStopKeyPropagation("a")).toBe(false);
    expect(shouldStopKeyPropagation("Escape")).toBe(false);
    expect(shouldStopKeyPropagation("Enter")).toBe(false);
  });
});

describe("tryRestoreSelection", () => {
  const makeTextarea = (value: string) => {
    const el = document.createElement("textarea");
    el.value = value;
    document.body.appendChild(el);
    return el;
  };

  it("restores the saved selection range", () => {
    const el = makeTextarea("abcd");
    tryRestoreSelection(el, 1, 3);
    expect(el.selectionStart).toBe(1);
    expect(el.selectionEnd).toBe(3);
    el.remove();
  });

  it("no-ops when either offset is missing", () => {
    const el = makeTextarea("abcd");
    const spy = vi.spyOn(el, "setSelectionRange");
    tryRestoreSelection(el, undefined, 3);
    tryRestoreSelection(el, 1, undefined);
    expect(spy).not.toHaveBeenCalled();
    el.remove();
  });

  it("warns instead of throwing when the range is rejected", () => {
    const el = makeTextarea("abcd");
    vi.spyOn(el, "setSelectionRange").mockImplementation(() => {
      throw new Error("rejected");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(() => tryRestoreSelection(el, 1, 3)).not.toThrow();
    expect(warn).toHaveBeenCalledWith("[UI] Failed to restore selection range", expect.any(Error));
    el.remove();
  });
});

describe("readCssNumber", () => {
  it("parses pixel values", () => {
    const style = styleOf({ lineHeight: "20px", fontSize: "16px" });
    expect(readCssNumber(style, "lineHeight", 24)).toBe(20);
  });

  it("falls back for non-numeric or empty values", () => {
    expect(readCssNumber(styleOf({ lineHeight: "normal" }), "lineHeight", 24)).toBe(24);
    expect(readCssNumber(styleOf({ paddingTop: "" }), "paddingTop", 8)).toBe(8);
  });

  it("falls back for a zero value (falsy), matching the original || semantics", () => {
    expect(readCssNumber(styleOf({ fontSize: "0px" }), "fontSize", 16)).toBe(16);
  });
});

describe("computePickerPosition", () => {
  const fullStyle = styleOf({
    lineHeight: "24px",
    paddingTop: "8px",
    paddingLeft: "8px",
    fontSize: "16px",
  });

  it("anchors the popover below the cursor line", () => {
    const el = { scrollTop: 0, scrollLeft: 0, clientHeight: 600, clientWidth: 400 };
    expect(computePickerPosition(fullStyle, el, 0, 0)).toEqual({ top: 48, left: 8 });
  });

  it("accounts for scroll offsets", () => {
    const el = { scrollTop: 100, scrollLeft: 5, clientHeight: 600, clientWidth: 400 };
    const pos = computePickerPosition(fullStyle, el, 2, 3);
    expect(pos.top).toBe(0); // 8 + 48 - 100 + 24 + 16 = -4 → clamped
    expect(pos.left).toBeCloseTo(8 + 3 * (16 * 0.55) - 5);
  });

  it("clamps to the textarea bounds", () => {
    const el = { scrollTop: 0, scrollLeft: 0, clientHeight: 300, clientWidth: 400 };
    const pos = computePickerPosition(fullStyle, el, 20, 100);
    expect(pos.top).toBe(50); // clientHeight - 250
    expect(pos.left).toBe(140); // clientWidth - 260
  });

  it("falls back to default metrics for unresolvable styles", () => {
    const el = { scrollTop: 0, scrollLeft: 0, clientHeight: 600, clientWidth: 400 };
    const style = styleOf({ lineHeight: "normal", paddingTop: "", paddingLeft: "", fontSize: "" });
    expect(computePickerPosition(style, el, 0, 0)).toEqual({ top: 48, left: 8 });
  });
});

describe("charOffsetAtLineStart", () => {
  const text = "a\nbc\ndef";

  it("returns 0 for the first line or negative indexes", () => {
    expect(charOffsetAtLineStart(text, 0)).toBe(0);
    expect(charOffsetAtLineStart(text, -1)).toBe(0);
  });

  it("returns the offset preceding the given line", () => {
    expect(charOffsetAtLineStart(text, 1)).toBe(1);
    expect(charOffsetAtLineStart(text, 2)).toBe(4);
  });
});

describe("resolvePageScroll", () => {
  const text = "line1\nline2\nline3\nline4"; // 4 lines

  it("scrolls down one page and moves the cursor to the target line start", () => {
    const update = resolvePageScroll(text, 0, 0, 20, 100, 10, "down");
    expect(update).toEqual({ scrollTop: 20, selectionOffset: 11 }); // line index 2
  });

  it("scrolls up one page and never goes past the first line", () => {
    const update = resolvePageScroll(text, 13, 50, 20, 100, 10, "up"); // cursor in line3
    expect(update).toEqual({ scrollTop: 30, selectionOffset: 0 });
  });

  it("clamps the scroll target to the document height", () => {
    const update = resolvePageScroll(text, 0, 0, 20, 25, 10, "down");
    expect(update.scrollTop).toBe(5); // scrollHeight - clientHeight
  });

  it("clamps the target line to the last line", () => {
    const update = resolvePageScroll(text, 0, 0, 200, 400, 10, "down"); // 20 lines/page
    expect(update.selectionOffset).toBe(charOffsetAtLineStart(text, 3));
  });

  it("always moves at least one line per page", () => {
    const update = resolvePageScroll(text, 0, 0, 5, 100, 10, "down"); // floor(0.5) → 1
    expect(update.selectionOffset).toBe(5); // "line1".length
  });
});

describe("isPageKey", () => {
  it("matches PageUp/PageDown only", () => {
    expect(isPageKey(key({ key: "PageUp" }))).toBe(true);
    expect(isPageKey(key({ key: "PageDown" }))).toBe(true);
    expect(isPageKey(key({ key: "ArrowUp" }))).toBe(false);
  });
});
