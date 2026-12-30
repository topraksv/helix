/** The family's components, and the ones only Helix has, under names the kit does not export. */

import { lazy, Suspense, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Animated, Platform, Pressable, StyleSheet, Text, View, type ScrollViewInstance, type StyleProp, type ViewInstance, type ViewStyle } from "react-native";
import CalculatorIcon from "lucide-react-native/icons/calculator";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";

import { addMonthsToKey, type MonthKey } from "../domain/calendar";
import { INPUT_LIMITS } from "../domain/input";
import { formatMinorCompact, formatMinorInput, formatMoneyInputLive, majorToMinor, parseAmountExpression, readAmountExpression } from "../domain/money";
import { monthLabel, tr } from "../i18n/tr";
import type { LiveQueryStatus } from "../kit/data/live-query";
import { typeAmount, type TypedAmount } from "../kit/domain/typed-amount";
import { Actions, Leave } from "../kit/ui/dialog";
import { confirmDiscard } from "../kit/ui/dirty-exit";
import { useEscape } from "../kit/ui/date-field";
import { Body, Button, Card, Divider, FieldError, fieldAccessoryStyle, FieldLabel, IconButton, Notice, ReadFailed, Screen, TextField, Toggle, useShake } from "../kit/ui/components";
import { selectionTap } from "../kit/ui/haptics";
import { interactionBleed, interactionSurface } from "../kit/ui/interaction";
import type Pad from "../kit/ui/calculator-pad";
import { RowMotion } from "../kit/ui/layout-motion";
import { useRotatingPlaceholder } from "../kit/ui/placeholders";
import type { Birthplace } from "../kit/ui/row-birth";
import { InCard } from "../kit/ui/rows";
import { DelayedLoading, LoadingIndicator } from "./loading-indicator";
import { OperationFlow, type OperationFlowKind } from "./operation-flow";
import type { TrackedOperationState } from "./operation-guard";
import { Amount, DisclosureChevron, Heading, Row, Skeleton, SkeletonBox, Spread } from "./primitives";
import { SelectOptionMark, SelectOptions, type CreateAction, type SelectOption } from "./selection-controls";
import { appType, borderWidth, controlSize, density, field as fieldBox, iconSize, iconStroke, radius, spacing, type, useTheme, weight } from "./theme";

export * from "../kit/ui/components";
export {
  Amount,
  DisclosureChevron,
  FadeIn,
  Heading,
  InitialsBadge,
  InlineDisclosure,
  Label,
  Row,
  SegmentBar,
  Skeleton,
  Spread,
  Title,
} from "./primitives";
export { SelectionGrid } from "./selection-controls";

/** What a screen's reads are doing over rows already drawn: a first read, one that has fallen behind, one that failed. */
export function DataStateNotice({ status, retry }: { status: LiveQueryStatus; retry: () => void }) {
  if (status === "ready") return null;
  if (status === "loading") {
    return (
      <DelayedLoading>
        <View accessibilityLiveRegion="polite" style={{ alignItems: "center", gap: spacing.sm, paddingVertical: spacing.md, marginBottom: spacing.md }}>
          <LoadingIndicator />
          <Body muted>{tr.dataState.loading}</Body>
        </View>
      </DelayedLoading>
    );
  }
  const stale = status === "stale";
  return (
    <View style={{ marginBottom: spacing.md }}>
      <Notice tone={stale ? "warning" : "error"} text={stale ? tr.dataState.stale : tr.dataState.error} />
      <View style={{ alignSelf: "flex-start" }}>
        <Button size="sm" variant="secondary" label={tr.common.retry} onPress={retry} />
      </View>
    </View>
  );
}

/**
 * The frame a screen shows before its rows exist. The early return stays at the call site, so the ready branch is
 * never built out of data that is not there yet.
 */
export function DataGateScreen({ status, retry, skeleton, children, ...screen }: ComponentProps<typeof Screen> & {
  status: LiveQueryStatus;
  retry: () => void;
  /** The shape the screen will have once the data lands: without one the page is blank and then shifts. */
  skeleton?: ReactNode;
}) {
  return (
    <Screen {...screen}>
      {children}
      {status === "error" ? <ReadFailed queries={[{ retry }]} /> : status === "loading" && skeleton ? skeleton : <DataStateNotice status={status} retry={retry} />}
    </Screen>
  );
}

/** What a long operation is doing, once it has lasted long enough to say so. Leave `onCancel` out once its commit starts: nothing can take that back. */
export function OperationStatusNotice({ state, label, onCancel }: { state: TrackedOperationState; label: string; onCancel?: () => void }) {
  if (!state.active) return null;
  return (
    <DelayedLoading>
      <Card>
        <View accessibilityLiveRegion="polite" style={{ gap: spacing.sm }}>
          <Row>
            <LoadingIndicator progress={state.progress} label={label} />
            <View style={{ flex: 1 }}>
              <Body>{label}</Body>
              {state.progress ? <Body muted>{tr.operation.progress(state.progress.completed, state.progress.total)}</Body> : null}
            </View>
          </Row>
          <Body muted>{tr.operation.dataSafe}</Body>
          {onCancel ? (
            <View style={{ alignSelf: "flex-start" }}>
              <Button size="sm" variant="ghost" label={tr.common.cancel} onPress={onCancel} />
            </View>
          ) : null}
        </View>
      </Card>
    </DelayedLoading>
  );
}

/** A card of rows with a hairline between them; one that arrives or leaves moves the others aside. */
export function CardList<T>({ items, keyExtractor, renderItem, header, bornFrom }: {
  items: readonly T[];
  keyExtractor: (item: T, index: number) => string;
  renderItem: (item: T, index: number) => ReactNode;
  header?: ReactNode;
  bornFrom?: Birthplace;
}) {
  if (items.length === 0) return null;
  return (
    <Card rows>
      {header}
      {/* The list draws its own hairlines, since not every row it holds is a `ListRow`, which would bring a second one. */}
      <InCard value="padded">
        {items.map((item, index) => (
          <RowMotion key={keyExtractor(item, index)} bornFrom={bornFrom}>
            {index > 0 ? <Divider flush /> : null}
            {renderItem(item, index)}
          </RowMotion>
        ))}
      </InCard>
    </Card>
  );
}

/** The shape a list keeps while its rows are read, so the real card pushes nothing down. */
export function CardListSkeleton() {
  return (
    <Card rows>
      {/* Out to the card's edges, so the light crosses the whole card and not the column its rows keep to. */}
      <SkeletonBox style={interactionBleed(density.list.cardPadding)}>
        {[0, 1, 2].map((row) => (
          <Row key={row} style={{ paddingVertical: spacing.md }}>
            <Skeleton width={controlSize.compact} height={controlSize.compact} radius={radius.sm} />
            <View style={{ flex: 1, gap: spacing.sm }}>
              <Skeleton width="60%" height={type.body.fontSize} />
              <Skeleton width="40%" height={type.small.fontSize} />
            </View>
          </Row>
        ))}
      </SkeletonBox>
    </Card>
  );
}

/** Shakes when an error arrives while what is typed stands still, a refused save, and not on a keystroke that is being corrected. */
function useRefusedShake(error: string | null | undefined, value: string) {
  const { style, shake } = useShake();
  const last = useRef(value);
  useEffect(() => {
    const typed = last.current !== value;
    last.current = value;
    if (error && !typed) shake();
  }, [error, value, shake]);
  return style;
}

/** Its own chunk: most sessions never open one. `lazy` forgets the type parameter, which the cast gives back. */
export const CalculatorPad = lazy(() => import("../kit/ui/calculator-pad")) as unknown as typeof Pad;

/** Room for "100.000,00" and the calculator beside it at 320, for a sum in millions from 360 up and in hundreds of them from 390; the name keeps the rest. */
const INLINE_AMOUNT = { width: "60%", minWidth: 156, maxWidth: 200 } as const;

/** Lira as it is typed ("1.234,56"), a sum included ("400+500"), or worked out on the calculator that opens under it; answers in kuruş. */
export function MoneyField({ label, value, onChangeMinor, placeholder, expression = false, inline = false, disabled = false, accessibilityLabel, testID, error }: {
  label?: string;
  value: string;
  onChangeMinor: (raw: string, minor: number | null) => void;
  placeholder?: string;
  /** Opens a keyboard that has + and −. */
  expression?: boolean;
  /** The name beside the box rather than over it, for amounts entered one under another. */
  inline?: boolean;
  disabled?: boolean;
  /** The field's name where a heading above already draws it. */
  accessibilityLabel?: string;
  testID?: string;
  error?: string | null;
}) {
  const { palette } = useTheme();
  const example = useRotatingPlaceholder(tr.placeholders.amount, placeholder == null && value.trim() === "");
  const [calculating, setCalculating] = useState(false);
  const calculator = useRef<ViewInstance>(null);
  const last = useRef<TypedAmount | null>(null);
  const take = (minor: number) => {
    last.current = null;
    onChangeMinor(formatMinorInput(minor), minor);
    setCalculating(false);
    // The pressed button goes with the pad, and focus with it.
    if (Platform.OS === "web") (calculator.current as unknown as HTMLElement | null)?.focus();
  };
  // A keyboard closes the pad it opened: the window it used to stand in closed on Escape.
  useEscape(calculating, calculator, () => {
    setCalculating(false);
    (calculator.current as unknown as HTMLElement | null)?.focus();
  });
  const shaken = useRefusedShake(error, value);
  const shown = formatMoneyInputLive(value);
  // An unfinished sum and an amount too large to store are two refusals: `null` alone would call both the limit.
  const read = readAmountExpression(shown);
  const misread = shown.trim() === "" || read.ok ? null : read.reason === "over-limit" ? tr.common.amountLimit : tr.common.amountUnreadable;
  const refusal = misread ?? error;
  const name = accessibilityLabel ?? label;
  const box = (
    <Animated.View style={shaken}>
      {/* Given its name or its error, `TextField` would keep `style` for a wrapper, and the calculator would lie over the error's line. */}
      <TextField
        testID={testID}
        value={shown}
        accessibilityLabel={name}
        accessibilityHint={refusal ? tr.a11y.fieldError(refusal) : undefined}
        accessibilityState={{ disabled }}
        maxLength={INPUT_LIMITS.money}
        editable={!disabled}
        onChangeText={(typed) => {
          last.current = typeAmount(shown, typed, last.current, formatMoneyInputLive);
          const raw = last.current.text;
          onChangeMinor(raw, raw.trim() === "" ? null : parseAmountExpression(raw));
        }}
        keyboardType={expression ? "numbers-and-punctuation" : "decimal-pad"}
        inputMode={expression ? "text" : "decimal"}
        placeholder={placeholder ?? example}
        // An example or a worked-out figure is drawn lighter than what is typed: at one weight it reads as an amount already there.
        style={{ ...appType.moneyInput, ...(shown === "" ? { fontWeight: weight.regular } : null), paddingRight: controlSize.minimumTarget, ...(refusal ? { borderColor: palette.error } : null) }}
      />
      {disabled ? null : (
        <Pressable
          ref={calculator}
          accessibilityRole="button"
          accessibilityLabel={tr.calc.open(name ?? tr.tx.amount)}
          aria-expanded={calculating}
          accessibilityState={{ expanded: calculating }}
          onPress={() => setCalculating(!calculating)}
          style={(state) => fieldAccessoryStyle(palette, state)}
        >
          <CalculatorIcon accessible={false} size={iconSize.control} color={palette.textSecondary} strokeWidth={iconStroke.regular} />
        </Pressable>
      )}
    </Animated.View>
  );
  return (
    <View style={{ marginBottom: spacing.md }}>
      {label && !inline ? <FieldLabel>{label}</FieldLabel> : null}
      {inline ? (
        <Row>
          <Body style={{ flex: 1, minWidth: 0 }}>{label}</Body>
          <View style={INLINE_AMOUNT}>{box}</View>
        </Row>
      ) : box}
      {refusal ? <FieldError text={refusal} /> : null}
      {calculating ? (
        <View testID="open-calculator" style={{ marginTop: spacing.md }}>
          <Suspense fallback={null}>
            <CalculatorPad toValue={majorToMinor} show={formatMinorCompact} unusable={tr.calc.unusable} onResult={take} />
          </Suspense>
        </View>
      ) : null}
    </View>
  );
}

/** One value out of a list too long to lay out: a field's own face, which opens the list. */
export function Select<T extends string>({ label, options, value, onChange, placeholder, disabled = false, onCreate, selectedOption, testID, error }: {
  label?: string;
  options: readonly SelectOption<T>[];
  value: T | null;
  onChange: (value: T) => void;
  placeholder?: string;
  disabled?: boolean;
  onCreate?: CreateAction | readonly CreateAction[];
  /** What `onCreate` made: shown as chosen, though the list does not offer it. */
  selectedOption?: SelectOption<T>;
  testID?: string;
  error?: string | null;
}) {
  const { palette } = useTheme();
  const [open, setOpen] = useState(false);
  const face = useRef<ViewInstance>(null);
  const chosen = options.find((option) => option.value === value) ?? (selectedOption?.value === value ? selectedOption : undefined);
  return (
    <View style={{ marginBottom: spacing.md }}>
      {label ? <FieldLabel>{label}</FieldLabel> : null}
      <Pressable
        ref={face}
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={label ?? placeholder ?? chosen?.label}
        aria-expanded={open}
        accessibilityState={{ disabled, expanded: open }}
        disabled={disabled}
        onPress={() => setOpen(true)}
        style={(state) => ({
          minHeight: fieldBox.height,
          flexDirection: "row",
          alignItems: "center",
          gap: spacing.sm,
          paddingHorizontal: fieldBox.padX,
          paddingVertical: spacing.sm,
          borderRadius: fieldBox.radius,
          borderWidth: borderWidth.outline,
          borderColor: error ? palette.error : open ? palette.focus : palette.controlBorder,
          ...interactionSurface(palette, state, { base: palette.surfaceAlt, enabled: !disabled }),
        })}
      >
        {chosen?.icon ? <SelectOptionMark icon={chosen.icon} color={disabled ? palette.textSecondary : palette.text} /> : null}
        <Text style={[type.body, { flex: 1, color: chosen && !disabled ? palette.text : palette.textSecondary }]}>{chosen?.label ?? placeholder ?? ""}</Text>
        <DisclosureChevron open={open} />
      </Pressable>
      {error ? <FieldError text={error} /> : null}
      <Leave>{open ? <SelectOptions label={label} options={options} value={value} onChange={onChange} onCreate={onCreate} onClose={() => setOpen(false)} returnFocusRef={face} /> : null}</Leave>
    </View>
  );
}

/** A name between the two buttons that step it; leave a button's handler out at the end it cannot pass. */
export function Stepper({ name, onPrevious, onNext }: { name: string; onPrevious?: () => void; onNext?: () => void }) {
  const step = (go: (() => void) | undefined) => () => {
    selectionTap();
    go?.();
  };
  return (
    <Spread>
      <IconButton icon={ChevronLeft} label={tr.common.previous} disabled={!onPrevious} onPress={step(onPrevious)} />
      <Heading style={{ marginVertical: 0 }}>{name}</Heading>
      <IconButton icon={ChevronRight} label={tr.common.next} disabled={!onNext} onPress={step(onNext)} />
    </Spread>
  );
}

export function MonthStepper({ value, onChange, min, max }: { value: MonthKey; onChange: (month: MonthKey) => void; min?: MonthKey; max?: MonthKey }) {
  return (
    <View style={{ marginBottom: spacing.md }}>
      <Stepper
        name={monthLabel(value)}
        onPrevious={min && value <= min ? undefined : () => onChange(addMonthsToKey(value, -1))}
        onNext={max && value >= max ? undefined : () => onChange(addMonthsToKey(value, 1))}
      />
    </View>
  );
}

/** How a form inside a card ends, on every page: the way out where it opened over something, then the save, `secondary` where the page has a filled button already. A page that is itself a form ends in `FormActions`. */
export function CardActions({ label = tr.common.save, onSave, onCancel, dirty = false, loading = false, children, ...save }: Pick<ComponentProps<typeof Button>, "loading" | "done" | "disabled" | "variant"> & {
  label?: string;
  onSave: () => void;
  onCancel?: () => void;
  /** What is typed differs from what is saved: leaving asks first. */
  dirty?: boolean;
  /** Another thing the card does, at the line's other end. */
  children?: ReactNode;
}) {
  return (
    <Actions>
      {children ? <View style={{ marginRight: "auto" }}>{children}</View> : null}
      {onCancel ? <Button label={tr.common.cancel} variant="ghost" disabled={loading} onPress={() => confirmDiscard(dirty, onCancel)} /> : null}
      <Button {...save} label={label} loading={loading} onPress={onSave} />
    </Actions>
  );
}

/** A row's name being edited where it stands, so what is typed keeps the row's full width. */
export function InlineEditRow({ field, saveDisabled, ...actions }: Pick<ComponentProps<typeof CardActions>, "onSave" | "onCancel" | "dirty"> & { field: ReactNode; saveDisabled?: boolean }) {
  return (
    <View style={{ paddingVertical: spacing.sm }}>
      {field}
      <CardActions {...actions} disabled={saveDisabled} />
    </View>
  );
}

/** A switch under a record's row: a quiet line says what it does, its spoken name whose it is. */
export function NamedToggle({ name, text, value, onValueChange }: { name: string; text: string; value: boolean; onValueChange: (value: boolean) => void }) {
  return (
    <Spread style={{ gap: spacing.sm }}>
      <Body muted style={{ ...type.small, flex: 1 }}>{text}</Body>
      <Toggle label={`${name} · ${text}`} value={value} onValueChange={onValueChange} />
    </Spread>
  );
}

/** A control and its hint as one block: the pull-up cancels part of the control's bottom margin, once instead of per screen. */
export function FieldNote({ children, note }: { children: ReactNode; note: ReactNode }) {
  const { palette } = useTheme();
  return (
    <View style={{ marginBottom: spacing.md }}>
      {children}
      <Text style={[type.small, { color: palette.textSecondary, marginTop: -spacing.sm }]}>{note}</Text>
    </View>
  );
}

/** A row of labelled figures that stays a row; every money value uses the shared compact formatter at the large-number threshold. */
export function MetricStrip({
  items,
  style,
  testID,
}: {
  /** One shape: money goes through the shared `Amount`; anything else is a node, left alone. */
  items: {
    label: string;
    /** Money. Rendered through the shared `Amount` display policy. */
    minor?: number;
    /** Colour for the figure; defaults to the app's neutral ink. */
    color?: string;
    /** Anything that is not money — a count, a badge. */
    node?: ReactNode;
  }[];
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const { palette } = useTheme();
  return (
    <View
      testID={testID}
      style={[
        {
          flexDirection: "row",
          flexWrap: "nowrap",
          gap: spacing.sm,
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: palette.border,
          marginTop: spacing.lg,
        },
        style,
      ]}
    >
      {items.map((item, at) => (
        <View
          key={item.label}
          style={{ flexGrow: 1, flexShrink: 1, minWidth: "30%", marginTop: spacing.sm, paddingLeft: at === 0 ? 0 : spacing.sm, borderLeftWidth: at === 0 ? 0 : StyleSheet.hairlineWidth, borderLeftColor: palette.border }}
        >
          {/* The columns are one height and the name takes what is spare, so a name of one line and one of two leave their figures level. */}
          <Text style={[type.small, { color: palette.textSecondary, flexGrow: 1 }]}>{item.label}</Text>
          {/* One bottom edge for the figures: each fits its own column, and a smaller line box sits higher, so the row is as tall as the largest and they hang from its floor. */}
          <View style={{ marginTop: 2, minHeight: Math.round(appType.amountCell.fontSize * 1.4), justifyContent: "flex-end" }}>
            {item.minor != null ? (
              <Amount
                minor={item.minor}
                colorized={false}
                color={item.color ?? palette.textStrong}
                style={{ textAlign: "left" }}
              />
            ) : item.node}
          </View>
        </View>
      ))}
    </View>
  );
}

/** For a form above its own list, where a row's edit must visibly land on the form, and for a long one whose refused save marks a field at its top. */
export function useScrollToForm() {
  const scrollRef = useRef<ScrollViewInstance>(null);
  return { scrollRef, scrollToForm: () => scrollRef.current?.scrollTo({ y: 0, animated: true }) };
}

/** The whole screen while an account operation runs: signing out, freezing and deleting end the session on the same blank page, so it names which. */
export function WaitingNotice({ message, title, kind }: { message: string; title: string; kind: OperationFlowKind }) {
  return (
    <DelayedLoading>
      <View testID="waiting-notice" style={{ width: "100%", alignItems: "center", paddingHorizontal: spacing.lg }}>
        <OperationFlow kind={kind} title={title} label={message} presentation="waiting" />
      </View>
    </DelayedLoading>
  );
}
