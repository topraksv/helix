/** Layout rules read `useContentWidth()`, not the raw window width. */

import { useCallback, useState } from "react";
import { useWindowDimensions, type LayoutChangeEvent } from "react-native";

/** The width a layout rule should measure itself against. */
export function useContentWidth(): number {
  return useWindowDimensions().width;
}

/** Measure the box you are in when drawing at an explicit pixel width; a viewport number cannot know the columns around you. */
export function useMeasuredWidth(fallback: number): [number, (event: LayoutChangeEvent) => void] {
  const [width, setWidth] = useState(fallback);
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    const next = Math.round(event.nativeEvent.layout.width);
    setWidth((current) => (Math.abs(current - next) > 1 ? next : current));
  }, []);
  return [width, onLayout];
}
