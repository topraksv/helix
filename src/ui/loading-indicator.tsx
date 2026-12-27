/**
 * The app's one waiting visual and one delayed-reveal boundary, everywhere but
 * a cold start, which `launch.tsx` covers with the mark instead.
 *
 * `DelayedLoading` owns the shared 350 ms threshold, so callers delay either
 * the whole notice or the compact indicator without stacking timers.
 * `LoadingIndicator` itself is immediate: three easing dots for indeterminate
 * work, or the same stable frame as a progress bar when a phase ratio exists.
 * Reduced motion holds the dots still.
 */

import React, { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, View } from "react-native";
import { useReducedMotion } from "../kit/ui/motion";
import { tr } from "../i18n/tr";
import { appMotion, circle, loadingSize, motion, radius, useTheme } from "./theme";

const DOTS = 3;

export interface ProgressValue {
  completed: number;
  total: number;
}

export function DelayedLoading({ children }: { children: ReactNode }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), motion.reveal);
    return () => clearTimeout(timer);
  }, []);
  return visible ? children : null;
}

export function LoadingIndicator({
  size = 8,
  progress,
  label = tr.dataState.loading,
  color,
}: {
  size?: number;
  progress?: ProgressValue | null;
  label?: string;
  /** Ink for the dots. Defaults to the accent; a filled control passes its own
   *  foreground, because the accent ON the accent is nothing at all. */
  color?: string;
}) {
  const { palette } = useTheme();
  const ink = color ?? palette.primary;
  const reducedMotion = useReducedMotion();
  // One value per dot, so each sits at its own point in the same cycle.
  const [values] = useState(() => Array.from({ length: DOTS }, () => new Animated.Value(0)));

  useEffect(() => {
    if (reducedMotion || progress) return;
    const loops = values.map((value, index) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay((appMotion.loading / DOTS) * index),
          Animated.timing(value, { toValue: 1, duration: appMotion.loading / 2, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
          Animated.timing(value, { toValue: 0, duration: appMotion.loading / 2, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
          Animated.delay((appMotion.loading / DOTS) * (DOTS - 1 - index)),
        ]),
      ),
    );
    for (const loop of loops) loop.start();
    return () => {
      for (const loop of loops) loop.stop();
    };
  }, [progress, reducedMotion, values]);

  const completed = progress
    ? Math.min(Math.max(progress.completed, 0), Math.max(progress.total, 1))
    : 0;
  const total = progress ? Math.max(progress.total, 1) : 1;
  // Width is layout, so this one is off the native driver.
  const ratio = completed / total;
  const [fill] = useState(() => new Animated.Value(ratio));
  const settledRatio = useRef(ratio);
  useEffect(() => {
    if (settledRatio.current === ratio) return;
    settledRatio.current = ratio;
    if (reducedMotion) {
      fill.setValue(ratio);
      return;
    }
    const animation = Animated.timing(fill, {
      toValue: ratio,
      duration: motion.standard,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    });
    animation.start();
    return () => animation.stop();
  }, [ratio, fill, reducedMotion]);
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityState={{ busy: true }}
      accessibilityValue={progress ? { min: 0, max: total, now: completed } : undefined}
      style={{ flexDirection: "row", alignItems: "center", gap: size }}
    >
      {progress ? (
        <View
          style={{
            width: loadingSize.progressWidth,
            height: Math.max(size - 2, 6),
            borderRadius: radius.full,
            backgroundColor: palette.surfaceStrong,
            overflow: "hidden",
          }}
        >
          <Animated.View
            style={{
              width: fill.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] }),
              height: "100%",
              borderRadius: radius.full,
              backgroundColor: ink,
            }}
          />
        </View>
      ) : (
        values.map((value, index) => (
          <Animated.View
            key={index}
            style={{
              width: size,
              height: size,
              borderRadius: circle(size),
              backgroundColor: ink,
              opacity: reducedMotion ? 0.55 : value.interpolate({ inputRange: [0, 1], outputRange: [0.25, 1] }),
            }}
          />
        ))
      )}
    </View>
  );
}

export function DelayedLoadingIndicator(props: React.ComponentProps<typeof LoadingIndicator>) {
  return (
    <DelayedLoading>
      <LoadingIndicator {...props} />
    </DelayedLoading>
  );
}
