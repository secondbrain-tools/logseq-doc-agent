/** Anything carrying modifier-key state (mouse or focus events). */
export type ModifierLike = {
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
};

type HoverAction = "accept" | "revert" | "diff";

type HoverHandler = (
  action: HoverAction,
  isEnter: boolean,
  e?: ModifierLike,
) => void;

/**
 * Hover/focus event attributes for a merge action button.
 * Returns an empty object for the passive indicator (no preview handlers).
 */
export function actionHoverProps(
  isIndicator: boolean,
  action: HoverAction,
  handler: HoverHandler,
): Record<string, unknown> {
  if (isIndicator) return {};
  return {
    onmouseenter: (e: MouseEvent) => handler(action, true, e),
    onmouseleave: () => handler(action, false),
    // Focus events carry no modifier state; preview stays off like mouseleave.
    onfocus: () => handler(action, true),
    onblur: () => handler(action, false),
  };
}
