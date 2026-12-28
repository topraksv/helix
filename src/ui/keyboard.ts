/**
 * Desktop-web keyboard ergonomics: press Enter to submit a form.
 *
 * Not while a modal is open: Enter on a dialog would also save the form
 * beneath it. Multiline note fields are left alone too, where
 * Enter means "new line".
 *
 * All no-ops off web (native has its own return-key handling).
 */

import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import { focusOwnsEnterKey } from "./submit-shortcut";

/**
 * Submit `onSubmit` when the user presses Enter (web only). Disabled via
 * `enabled` (e.g. when the form is invalid), while any modal is open, or when
 * the focused control owns Enter itself.
 */
export function useSubmitOnEnter(onSubmit: () => void, enabled = true): void {
  const ref = useRef(onSubmit);
  ref.current = onSubmit;
  useEffect(() => {
    if (Platform.OS !== "web" || !enabled) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.isComposing || document.querySelector('[aria-modal="true"]')) return;
      if (focusOwnsEnterKey(document.activeElement as HTMLElement | null)) return;
      e.preventDefault();
      ref.current();
    };
    // Capture phase: react-native-web's single-line TextInput swallows Enter on
    // bubble (onSubmitEditing + stopPropagation), so a bubble listener never
    // sees it. On the document, not the window: the calculator opened under a
    // field takes its Enter on the window and stops it there, or the sum's
    // Enter would also save the form.
    document.addEventListener("keydown", handler, true);
    return () => document.removeEventListener("keydown", handler, true);
  }, [enabled]);
}
