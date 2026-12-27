import { Platform, type ScrollViewProps } from "react-native";
import { KeyboardSafeScrollView } from "../kit/ui/keyboard-safe";

const ROOM = 96;

/** A virtualised list's scroller, for `renderScrollComponent`: the list calls it outside React, so it is a callback that makes an element and never a component with hooks. */
export function renderKeyboardSafeListScroll(props: ScrollViewProps) {
  return (
    <KeyboardSafeScrollView
      {...props}
      bottomOffset={ROOM}
      extraKeyboardSpace={ROOM}
      keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustContentInsets={false}
    />
  );
}
