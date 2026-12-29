/**
 * The calculator: a display and its keys, drawn in place under the field that asks for it, or on a page of its own
 * with no `onResult`. The default export, so an app can load it as its own chunk and its entry carries none of the
 * arithmetic. Of the `calculator` feature, as the arithmetic is.
 */

import { useEffect, useEffectEvent, useRef, useState, type ReactNode, type RefObject } from "react";
import { Animated, Platform, ScrollView, Text, View, type ScrollViewInstance, type ViewInstance } from "react-native";
import Delete from "lucide-react-native/icons/delete";

import { tr } from "../../i18n/tr";
import { calculatorPad, circle, field, iconSize, iconStroke, motion, spacing, type, useTheme } from "../../ui/theme";
import { CALC_START, feedbackOf, formatNumber, keyFrom, press, previewOf, resultOf, shownOf, type Calc, type CalcKey } from "../domain/calculator";
import { Button } from "./controls";
import { pane } from "./glass";
import { useReduceTransparency } from "./glass-state";
import { haptic } from "./haptics";
import { interactionSurface } from "./interaction";
import { isReducedMotion, useSpringTo } from "./motion";
import { Press } from "./press";
import { useRevealed } from "./reveal";

/** A minus as wide as the plus over it; the arithmetic knows it as the keyboard's hyphen. */
const drawn = (sign: string) => (sign === "-" ? "−" : sign);

interface Use<T> {
  /** The number as what the app stores, or `null` for one it cannot take. */
  toValue: (result: number) => T | null;
  /** That value as the app writes it, on the button. */
  show: (value: T) => string;
  /** The button's words for a result it cannot take. */
  unusable: string;
  onResult: (value: T) => void;
}

export default function CalculatorPad<T>(props: Use<T> | { [K in keyof Use<T>]?: undefined }) {
  const [state, setState] = useState<Calc>(CALC_START);
  const root = useRef<ViewInstance>(null);
  const opens = props.onResult != null;
  const [arrival] = useState(() => new Animated.Value(opens && !isReducedMotion() ? 0 : 1));
  useSpringTo(arrival, 1);
  useRevealed(root, opens);
  const result = resultOf(state);
  const value = props.onResult && !Number.isNaN(result) ? props.toValue(result) : null;
  // A pad showing its bare 0 has nothing to refuse yet, and C and ⌫ bring it back to that.
  const atRest = state.current === "0" && state.op == null && !state.done && !state.error;
  const tap = (key: CalcKey) => {
    haptic(feedbackOf(state, key));
    setState((current) => press(current, key));
  };
  const use = () => {
    if (props.onResult && value != null) props.onResult(value);
  };
  useTyping(root, (key) => {
    // With nothing pending the result stands, and a second Enter takes it.
    if (key === "Enter" && state.op == null) return use();
    const named = keyFrom(key);
    if (named) tap(named);
  });
  return (
    <Animated.View
      ref={root}
      style={{ gap: spacing.md, opacity: arrival, transform: [{ translateY: arrival.interpolate({ inputRange: [0, 1], outputRange: [-motion.travel.rise, 0] }) }] }}
    >
      <Display state={state} />
      <Keys onKey={tap} />
      {props.onResult ? <Button label={value != null ? tr.calc.use(props.show(value)) : atRest ? tr.calc.use() : props.unusable} disabled={value == null} onPress={use} /> : null}
    </Animated.View>
  );
}

/** The pads on screen, oldest first: a page may hold one while a field opens another, and only the newest is typed on. */
const pads: object[] = [];

/** Whether a key pressed on `target` is the pad's: not under another modal, not in a text field, and an Enter only where it presses nothing else. */
function reaches(pad: HTMLElement, target: HTMLElement, key: string, opener: Element | null): boolean {
  const modal = Array.from(document.querySelectorAll('[aria-modal="true"]')).at(-1);
  if (modal && !modal.contains(pad)) return false;
  if (target.isContentEditable || target.matches("input, textarea, select")) return false;
  return key !== "Enter" || target.tabIndex < 0 || target === opener || pad.contains(target);
}

/**
 * A desktop keyboard types on the pad. Its keys are taken on their way down, before react-native-web's own press: focus
 * stays on the control that opened the pad, and Enter there would press it again and close the pad with the sum in it.
 * Any other control outside the pad keeps its Enter, and a text field all of its keys.
 */
function useTyping(root: RefObject<ViewInstance | null>, onKey: (key: string) => void): void {
  const typed = useEffectEvent(onKey);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const pad = {};
    const opener = document.activeElement;
    pads.push(pad);
    const listen = (event: KeyboardEvent) => {
      const { key, target } = event;
      if (pads.at(-1) !== pad || event.altKey || event.ctrlKey || event.metaKey || keyFrom(key) == null) return;
      const node = root.current as unknown as HTMLElement | null;
      if (!node || !(target instanceof HTMLElement) || !reaches(node, target, key, opener)) return;
      event.preventDefault();
      event.stopPropagation();
      typed(key);
    };
    window.addEventListener("keydown", listen, true);
    return () => {
      window.removeEventListener("keydown", listen, true);
      pads.splice(pads.indexOf(pad), 1);
    };
  }, [root]);
}

/** Three fixed lines (the pending operation, the number, the preview), so nothing resizes as it changes. */
function Display({ state }: { state: Calc }) {
  const { palette } = useTheme();
  const preview = previewOf(state);
  const shown = state.error ? tr.calc.error : shownOf(state);
  const previewText = preview == null ? undefined : formatNumber(preview);
  return (
    <View
      accessible
      accessibilityLiveRegion="polite"
      accessibilityLabel={tr.calc.display(shown, previewText)}
      style={{
        minHeight: calculatorPad.displayHeight,
        justifyContent: "center",
        paddingHorizontal: field.padX,
        borderRadius: field.radius,
        backgroundColor: palette.surfaceAlt,
      }}
    >
      <Line>
        <Text style={[type.small, { color: palette.textSecondary }]}>{state.op ? `${formatNumber(state.accumulator ?? 0)} ${drawn(state.op)}` : " "}</Text>
      </Line>
      <Line>
        <Text style={[type.amount, { color: palette.text }]}>{shown}</Text>
      </Line>
      <Line>
        <Text style={[type.small, { color: palette.text }]}>{previewText ? `= ${previewText}` : " "}</Text>
      </Line>
    </View>
  );
}

/** One line held at its end, where the next digit lands; a longer number is scrolled to rather than cut, as a browser has no ellipsis at the head. */
function Line({ children }: { children: ReactNode }) {
  const line = useRef<ScrollViewInstance>(null);
  return (
    <ScrollView
      ref={line}
      horizontal
      tabIndex={-1}
      showsHorizontalScrollIndicator={false}
      onContentSizeChange={() => line.current?.scrollToEnd({ animated: false })}
      style={{ flexGrow: 0 }}
      contentContainerStyle={{ flexGrow: 1, justifyContent: "flex-end" }}
    >
      {children}
    </ScrollView>
  );
}

const ROWS: readonly (readonly CalcKey[])[] = [
  ["C", "⌫", "÷", "×"],
  ["7", "8", "9", "-"],
  ["4", "5", "6", "+"],
];
const OPERATORS: readonly CalcKey[] = ["÷", "×", "-", "+"];

/** The room `columns` of the four take: a wide one starts from the gaps it covers, so every edge stays in line unmeasured. */
const across = (columns: number) => ({ flexGrow: columns, flexShrink: 1, flexBasis: (columns - 1) * spacing.sm, minWidth: 0 });
const row = { flexDirection: "row", gap: spacing.sm } as const;

function Keys({ onKey }: { onKey: (key: CalcKey) => void }) {
  const key = (name: CalcKey, columns = 1) => <Key key={name} name={name} columns={columns} onPress={() => onKey(name)} />;
  return (
    <View style={{ gap: spacing.sm }}>
      {ROWS.map((names) => (
        <View key={names[0]} style={row}>
          {names.map((name) => key(name))}
        </View>
      ))}
      <View style={row}>
        <View style={{ ...across(3), gap: spacing.sm }}>
          <View style={row}>{(["1", "2", "3"] as const).map((name) => key(name))}</View>
          <View style={row}>
            {key("0", 2)}
            {key(",")}
          </View>
        </View>
        {key("=")}
      </View>
    </View>
  );
}

function Key({ name, columns, onPress }: { name: CalcKey; columns: number; onPress: () => void }) {
  const { palette, scheme } = useTheme();
  const { backgroundColor, ...glass } = pane(scheme, "card", useReduceTransparency());
  const operator = OPERATORS.includes(name);
  // The one key that answers is filled, as the screen's one action is.
  const equals = name === "=";
  const ink = equals ? palette.onPrimary : operator ? palette.primaryText : name === "C" || name === "⌫" ? palette.textSecondary : palette.text;
  return (
    <Press
      accessibilityRole="button"
      accessibilityLabel={tr.calc.key(name)}
      onPress={onPress}
      style={(state) => ({
        ...glass,
        ...across(columns),
        minHeight: calculatorPad.keyHeight,
        borderRadius: circle(calculatorPad.keyHeight),
        borderCurve: "continuous",
        alignItems: "center",
        justifyContent: "center",
        ...interactionSurface(palette, state, { base: equals ? palette.primary : operator ? palette.primarySoft : (backgroundColor as string) }),
      })}
    >
      {name === "⌫" ? (
        <Delete accessible={false} size={iconSize.tile} color={ink} strokeWidth={iconStroke.regular} />
      ) : (
        <Text style={[type.keypad, { color: ink }]}>{drawn(name)}</Text>
      )}
    </Press>
  );
}
