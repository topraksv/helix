import { useEffect, useState } from "react";
import { Animated, Easing, Platform, StyleSheet, Text, View } from "react-native";
import KeyRound from "lucide-react-native/icons/key-round";
import LogOut from "lucide-react-native/icons/log-out";
import Mail from "lucide-react-native/icons/mail";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import ShieldCheck from "lucide-react-native/icons/shield-check";
import Snowflake from "lucide-react-native/icons/snowflake";
import Trash from "lucide-react-native/icons/trash";
import WalletCards from "lucide-react-native/icons/wallet-cards";
import type { LucideIcon } from "lucide-react-native";
import { circle, radius, spacing, type, useTheme } from "./theme";
import { useReducedMotion } from "../kit/ui/motion";

export type OperationFlowKind =
  | "sign-in"
  | "sign-up"
  | "reset"
  | "initialize"
  | "restore"
  | "sign-out"
  | "local-sign-out"
  | "delete"
  | "freeze"
  | "reactivate";

type Tone = "primary" | "secondary" | "success" | "warning" | "destructive";
type Visual = readonly [LucideIcon, Tone];
const operationVisuals: Record<OperationFlowKind, Visual> = {
  "sign-in": [KeyRound, "primary"],
  "sign-up": [ShieldCheck, "success"],
  reset: [Mail, "secondary"],
  initialize: [WalletCards, "primary"],
  restore: [RefreshCw, "secondary"],
  "sign-out": [LogOut, "secondary"],
  "local-sign-out": [LogOut, "destructive"],
  delete: [Trash, "destructive"],
  freeze: [Snowflake, "warning"],
  reactivate: [KeyRound, "success"],
};

/** One operation-specific visual and one caption; callers cannot duplicate it. */
export function OperationFlow({
  kind,
  label,
  title,
  presentation = "inline",
}: {
  kind: OperationFlowKind;
  label: string;
  /** Names the operation on the full-page waiting view. */
  title?: string;
  presentation?: "inline" | "waiting" | "hero";
}) {
  const { palette } = useTheme();
  const [Icon, tone] = operationVisuals[kind];
  const color = palette[tone];
  const destructive = tone === "destructive";
  const hero = presentation === "hero";
  const waiting = presentation === "waiting";
  const reducedMotion = useReducedMotion();
  const [pulse] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!waiting) return;
    if (reducedMotion) {
      pulse.setValue(0.7);
      return;
    }
    // Opacity/scale only, so the loop stays off the JS thread the operation is busy on.
    const step = (toValue: number) =>
      Animated.timing(pulse, { toValue, duration: 1100, easing: Easing.inOut(Easing.quad), useNativeDriver: Platform.OS !== "web" });
    const loop = Animated.loop(Animated.sequence([step(1), step(0)]));
    loop.start();
    return () => loop.stop();
  }, [waiting, reducedMotion, pulse]);

  if (waiting) {
    // A whole-page composition: the operation's own mark, its name, and the
    // sentence that says what is happening to the data. The medallion carries
    // the running indicator so the page never shows a bare spinner with no
    // subject, and the tone comes from the operation — a deletion is not the
    // same event as a sign-out and must not look like one.
    return (
      <View
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={title ? `${title}. ${label}` : label}
        accessibilityValue={{ text: label }}
        style={{ width: "100%", maxWidth: 440, alignItems: "center", gap: spacing.lg }}
      >
        <View accessible={false} style={{ width: 128, height: 128, alignItems: "center", justifyContent: "center" }}>
          {/* One slow breath, in the operation's own colour. A bare spinner
              says "something is happening"; this says which something, and it
              is the only motion on the page so it cannot compete with
              anything. Reduce Motion gets the same composition, still. */}
          <Animated.View
            style={{
              position: "absolute",
              width: 128,
              height: 128,
              borderRadius: circle(128),
              backgroundColor: color + "12",
              opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.35, 0.9] }),
              transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.82, 1] }) }],
            }}
          />
          <View
            style={{
              width: 96,
              height: 96,
              borderRadius: circle(96),
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: color + "1A",
              borderWidth: 1,
              borderColor: color + "3A",
            }}
          >
            <Icon accessible={false} size={34} color={color} strokeWidth={2} />
          </View>
        </View>
        <View style={{ gap: spacing.sm, alignItems: "center" }}>
          {title ? (
            <Text style={[type.heading, { color: destructive ? palette.errorText : palette.textStrong, textAlign: "center" }]}>
              {title}
            </Text>
          ) : null}
          <Text
            accessibilityLiveRegion="polite"
            style={[type.body, { color: palette.textSecondary, textAlign: "center", maxWidth: 380 }]}
          >
            {label}
          </Text>
        </View>
      </View>
    );
  }

  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{ text: label }}
      style={{
        width: "100%",
        maxWidth: hero ? 480 : undefined,
        alignItems: hero ? "stretch" : "flex-start",
        backgroundColor: hero ? palette.surface : "transparent",
        borderRadius: hero ? radius.lg : 0,
        borderWidth: hero ? StyleSheet.hairlineWidth : 0,
        borderColor: hero ? palette.border : "transparent",
        padding: hero ? spacing.lg : 0,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: hero ? spacing.md : spacing.sm }}>
        <View
          style={{
            width: hero ? 48 : 36,
            height: hero ? 48 : 36,
            flexShrink: 0,
            borderRadius: hero ? radius.md : 12,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: color + "18",
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: color + "80",
          }}
        >
          <Icon accessible={false} size={hero ? 28 : 17} color={color} strokeWidth={2.3} />
        </View>
        <Text
          accessibilityLiveRegion="polite"
          style={[
            hero ? type.label : type.small,
            {
              color: destructive ? palette.errorText : palette.text,
              flexShrink: 1,
            },
          ]}
        >
          {label}
        </Text>
      </View>
    </View>
  );
}
