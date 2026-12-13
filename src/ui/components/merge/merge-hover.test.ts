import { describe, expect, it, vi } from "vitest";
import { actionHoverProps } from "./merge-hover";

describe("actionHoverProps", () => {
  const handler = vi.fn();

  it("returns no handlers for the passive indicator", () => {
    expect(actionHoverProps(true, "accept", handler)).toEqual({});
  });

  it("wires enter/leave and focus/blur to the same handler", () => {
    const props = actionHoverProps(false, "revert", handler);
    const mouseEvent = { shiftKey: true } as MouseEvent;
    (props.onmouseenter as (e: MouseEvent) => void)(mouseEvent);
    (props.onmouseleave as () => void)();
    (props.onfocus as (e: FocusEvent) => void)({} as FocusEvent);
    (props.onblur as () => void)();
    expect(handler.mock.calls).toEqual([
      ["revert", true, mouseEvent],
      ["revert", false],
      // focus carries no modifier state, so no event is forwarded
      ["revert", true],
      ["revert", false],
    ]);
  });
});
