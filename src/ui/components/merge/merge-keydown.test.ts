import { describe, expect, it } from "vitest";
import {
  focusAdjacentButton,
  handleControlKey,
  isArrowKey,
  nextWrapIndex,
} from "./merge-keydown";

describe("isArrowKey", () => {
  it("detects arrow keys only", () => {
    expect(isArrowKey("ArrowRight")).toBe(true);
    expect(isArrowKey("ArrowLeft")).toBe(true);
    expect(isArrowKey("Enter")).toBe(false);
  });
});

describe("nextWrapIndex", () => {
  it("returns 0 when no button is active", () => {
    expect(nextWrapIndex("ArrowRight", -1, 3)).toBe(0);
  });

  it("advances and wraps forward", () => {
    expect(nextWrapIndex("ArrowRight", 0, 3)).toBe(1);
    expect(nextWrapIndex("ArrowRight", 2, 3)).toBe(0);
  });

  it("moves back and wraps backwards", () => {
    expect(nextWrapIndex("ArrowLeft", 2, 3)).toBe(1);
    expect(nextWrapIndex("ArrowLeft", 0, 3)).toBe(2);
  });
});

describe("handleControlKey", () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const makeButton = (label: string) => {
    const b = document.createElement("button");
    b.textContent = label;
    container.appendChild(b);
    return b;
  };
  const first = makeButton("a");
  const second = makeButton("b");

  const key = (key: string, mods: KeyboardEventInit = {}) =>
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...mods });

  it("consumes Enter on a focused button and re-dispatches a click with modifiers", () => {
    // jsdom's MouseEvent rejects `view: window` (global proxy), so patch a
    // compatible constructor that records the init options.
    type ShiftInit = MouseEventInit & { shiftKey?: boolean };
    const recorded: ShiftInit[] = [];
    const realMouseEvent = window.MouseEvent;
    // Assignment cast: DOM constructor slot reused for a recording stub.
    const StubMouseEvent = class extends Event {
      shiftKey: boolean;
      constructor(type: string, init: ShiftInit = {}) {
        super(type, init);
        recorded.push(init);
        this.shiftKey = init.shiftKey ?? false;
      }
    } as unknown as typeof MouseEvent;
    window.MouseEvent = StubMouseEvent;
    try {
      const clicked: Event[] = [];
      second.addEventListener("click", (e) => clicked.push(e));
      expect(handleControlKey(key("Enter", { shiftKey: true }), container, second)).toBe(true);
      expect(clicked).toHaveLength(1);
      expect(recorded[0].shiftKey).toBe(true);
    } finally {
      window.MouseEvent = realMouseEvent;
    }
  });

  it("consumes Enter without a button target but does not click", () => {
    const span = document.createElement("span");
    container.appendChild(span);
    expect(handleControlKey(key("Enter"), container, span)).toBe(true);
    container.removeChild(span);
  });

  it("consumes Escape by blurring the active element", () => {
    let blurred = false;
    const el = { blur: () => (blurred = true) } as unknown as HTMLElement;
    expect(handleControlKey(key("Escape"), container, el)).toBe(true);
    expect(blurred).toBe(true);
  });

  it("consumes arrow keys by focusing the adjacent button", () => {
    first.focus();
    handleControlKey(key("ArrowRight"), container, first);
    expect(document.activeElement).toBe(second);
  });

  it("ignores unrelated keys", () => {
    first.focus();
    expect(handleControlKey(key("a"), container, first)).toBe(false);
    expect(document.activeElement).toBe(first);
  });
});

describe("focusAdjacentButton", () => {
  it("skips disabled buttons via the selector and wraps to the first", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const b1 = document.createElement("button");
    const b2 = document.createElement("button");
    b2.disabled = true;
    container.append(b1, b2);
    b1.focus();
    focusAdjacentButton(container, b1, "ArrowRight");
    expect(document.activeElement).toBe(b1);
  });
});
