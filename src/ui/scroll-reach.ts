/** A text-only page's scroller, reachable by keyboard; it goes once every page carries its back control inside the scroller. */

import { useEffect, type RefObject } from "react";
import { findNodeHandle, Platform, type ScrollViewInstance } from "react-native";
import { devWarning } from "../services/logger";

function focusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(
    'a[href], button, input, select, textarea, [contenteditable="true"], [role="button"], [role="checkbox"], [role="option"], [role="radio"], [role="slider"], [role="spinbutton"], [role="switch"], [role="tab"]',
  )).filter((element) =>
    element.tabIndex >= 0 &&
    !element.hasAttribute("disabled") &&
    element.getAttribute("aria-disabled") !== "true" &&
    element.getClientRects().length > 0
  );
}

/**
 * The DOM element that actually scrolls, behind a react-native ScrollView ref.
 *
 * `getScrollableNode` is react-native-web's own accessor and is what the
 * library guarantees; `findNodeHandle` is the fallback for a ref that has been
 * forwarded through a wrapper which does not re-expose it.
 */
function scrollableNode(instance: ScrollViewInstance | null): HTMLElement | null {
  if (Platform.OS !== "web" || instance == null || typeof document === "undefined") return null;
  const candidate = instance as unknown as { getScrollableNode?: () => unknown };
  const node = typeof candidate.getScrollableNode === "function"
    ? candidate.getScrollableNode()
    : findNodeHandle(instance as never);
  return node instanceof HTMLElement ? node : null;
}

/** Our own mark, so a tab stop this hook added is the only one it removes. */
const SCROLL_FOCUS_MARK = "data-helix-scroll-focus";

/** Makes a text-only scroll region keyboard-reachable on web; set by readable screens only, and only while it overflows with nothing focusable inside. */
export function useKeyboardReachableScroller(ref: RefObject<ScrollViewInstance | null>, enabled: boolean): void {
  useEffect(() => {
    // Checked before touching the DOM: most screens are not `readable` and must pay nothing. The cleanup below undoes a stop when `enabled` goes false.
    if (!enabled || Platform.OS !== "web") return;

    const node = scrollableNode(ref.current);
    if (!node) {
      // `readable` promised a scroll region and there is none. Development only: devWarning persists, and per-mount writes would evict real crash breadcrumbs.
      if (typeof __DEV__ !== "undefined" && __DEV__) {
        devWarning("ui.readableScreen", "a readable Screen has no scroll region to make keyboard-reachable");
      }
      return;
    }

    const unmark = () => {
      if (!node.hasAttribute(SCROLL_FOCUS_MARK)) return;
      node.removeAttribute(SCROLL_FOCUS_MARK);
      node.removeAttribute("tabindex");
    };

    const sync = () => {
      const overflows = node.scrollHeight > node.clientHeight + 1;
      if (overflows && focusableElements(node).length === 0) {
        if (!node.hasAttribute(SCROLL_FOCUS_MARK)) {
          node.setAttribute(SCROLL_FOCUS_MARK, "true");
          node.tabIndex = 0;
        }
      } else {
        unmark();
      }
    };

    sync();
    // Content arrives after the first paint on every screen that loads data,
    // and a one-shot check would answer for the empty frame.
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    if (observer) {
      observer.observe(node);
      for (const child of Array.from(node.children)) observer.observe(child);
    }
    // Cleanup on every path, observer or not. Scoped to the scroller found at mount: swapping it later would need a callback ref.
    return () => {
      observer?.disconnect();
      unmark();
    };
  }, [ref, enabled]);
}
