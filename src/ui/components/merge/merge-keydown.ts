/** Handlers shared by the merge-controls keyboard dispatch. */

type ArrowKey = "ArrowRight" | "ArrowLeft";

export function isArrowKey(key: string): key is ArrowKey {
  return key === "ArrowRight" || key === "ArrowLeft";
}

/** Next button index when navigating with arrow keys (wraps, 0 when none active). */
export function nextWrapIndex(key: ArrowKey, currentIndex: number, length: number): number {
  if (currentIndex === -1) return 0;
  return key === "ArrowRight"
    ? (currentIndex + 1) % length
    : (currentIndex - 1 + length) % length;
}

export function focusAdjacentButton(
  container: HTMLElement,
  activeEl: HTMLElement,
  key: ArrowKey,
): void {
  const buttons = Array.from(
    container.querySelectorAll("button:not([disabled])"),
  ) as HTMLButtonElement[];
  const activeBtn = activeEl.closest("button");
  const currentIndex = buttons.indexOf(activeBtn as HTMLButtonElement);
  buttons[nextWrapIndex(key, currentIndex, buttons.length)]?.focus();
}

/** Re-dispatch an Enter keypress as a click, preserving modifier state. */
function clickViaMouseEvent(button: HTMLElement, e: KeyboardEvent): void {
  const mouseEvent = new MouseEvent("click", {
    bubbles: true,
    cancelable: true,
    view: e.view ?? window,
    shiftKey: e.shiftKey,
    ctrlKey: e.ctrlKey,
    metaKey: e.metaKey,
    altKey: e.altKey,
  });
  button.dispatchEvent(mouseEvent);
}

/**
 * Handle a keydown while focus is inside the merge controls.
 * Returns true when the key was consumed.
 */
export function handleControlKey(
  e: KeyboardEvent,
  container: HTMLElement,
  activeEl: HTMLElement,
): boolean {
  if (e.key === "Enter") {
    if (activeEl instanceof HTMLButtonElement) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      clickViaMouseEvent(activeEl, e);
    }
    return true;
  }
  if (e.key === "Escape") {
    activeEl.blur();
    return true;
  }
  if (isArrowKey(e.key)) {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    focusAdjacentButton(container, activeEl, e.key);
    return true;
  }
  return false;
}
