/** The family's components, and the ones only Helix has, under names the kit does not export. */

import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Animated, Pressable, Text, View, type ViewInstance } from "react-native";
import CalculatorIcon from "lucide-react-native/icons/calculator";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";

import { addMonthsToKey, type MonthKey } from "../domain/calendar";
import { INPUT_LIMITS } from "../domain/input";
import { formatMinorInput, formatMoneyInputLive, majorToMinor, parseAmountExpression, readAmountExpression } from "../domain/money";
import { monthLabel, tr } from "../i18n/tr";
import type { LiveQueryStatus } from "../kit/data/live-query";
import { Body, Button, Card, Divider, FieldError, fieldAccessoryStyle, FieldLabel, IconButton, Notice, ReadFailed, Screen, TextField, Toggle, useShake } from "../kit/ui/components";
import { selectionTap } from "../kit/ui/haptics";
import { interactionSurface } from "../kit/ui/interaction";
import { RowMotion } from "../kit/ui/layout-motion";
import { useRotatingPlaceholder } from "../kit/ui/placeholders";
import { CalculatorModal } from "./calculator";
import { examplePlaceholder } from "./input-placeholder";
import { DelayedLoading, LoadingIndicator } from "./loading-indicator";
import type { TrackedOperationState } from "./operation-guard";
import { DisclosureChevron, Heading, Row, Skeleton, Spread } from "./primitives";
import { SelectOptionMark, SelectOptions, type CreateAction, type SelectOption } from "./selection-controls";
import { appType, borderWidth, controlSize, field as fieldBox, iconSize, iconStroke, radius, spacing, type, useTheme } from "./theme";

export * from "../kit/ui/components";
export {
  Amount,
  Badge,
  controlStateStyle,
  DisclosureChevron,
  Eyebrow,
  FadeIn,
  Heading,
  InitialsBadge,
  InlineDisclosure,
  Label,
  Row,
  SegmentBar,
  Skeleton,
  Spread,
  STATUS_W,
  Title,
  useLedeAlignment,
} from "./primitives";
export { SelectionGrid } from "./selection-controls";
export { FieldNote, MetricStrip, useScrollToForm, WaitingNotice } from "./legacy";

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
export function CardList<T>({ items, keyExtractor, renderItem, header }: {
  items: readonly T[];
  keyExtractor: (item: T, index: number) => string;
  renderItem: (item: T, index: number) => ReactNode;
  header?: ReactNode;
}) {
  if (items.length === 0) return null;
  return (
    <Card rows>
      {header}
      {items.map((item, index) => (
        <RowMotion key={keyExtractor(item, index)}>
          {index > 0 ? <Divider flush /> : null}
          {renderItem(item, index)}
        </RowMotion>
      ))}
    </Card>
  );
}

/** The shape a list keeps while its rows are read, so the real card pushes nothing down. */
export function CardListSkeleton() {
  return (
    <Card rows>
      {[0, 1, 2].map((row) => (
        <Row key={row} style={{ paddingVertical: spacing.md }}>
          <Skeleton width={controlSize.compact} height={controlSize.compact} radius={radius.sm} />
          <View style={{ flex: 1, gap: spacing.sm }}>
            <Skeleton width="60%" height={type.body.fontSize} />
            <Skeleton width="40%" height={type.small.fontSize} />
          </View>
        </Row>
      ))}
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

/** Lira as it is typed ("1.234,56"), a sum included ("400+500"), or worked out on the calculator at its trailing edge; answers in kuruş. */
export function MoneyField({ label, value, onChangeMinor, placeholder, expression = false, disabled = false, accessibilityLabel, testID, error }: {
  label?: string;
  value: string;
  onChangeMinor: (raw: string, minor: number | null) => void;
  placeholder?: string;
  /** Opens a keyboard that has + and −. */
  expression?: boolean;
  disabled?: boolean;
  /** The field's name where a heading above already draws it. */
  accessibilityLabel?: string;
  testID?: string;
  error?: string | null;
}) {
  const { palette } = useTheme();
  const example = useRotatingPlaceholder(tr.placeholders.amount, placeholder == null && value.trim() === "", true);
  const [calculating, setCalculating] = useState(false);
  const calculator = useRef<ViewInstance>(null);
  const shaken = useRefusedShake(error, value);
  const shown = formatMoneyInputLive(value);
  // An unfinished sum and an amount too large to store are two refusals: `null` alone would call both the limit.
  const read = readAmountExpression(shown);
  const misread = shown.trim() === "" || read.ok ? null : read.reason === "over-limit" ? tr.common.amountLimit : tr.common.amountUnreadable;
  const refusal = misread ?? error;
  const name = accessibilityLabel ?? label;
  return (
    <View style={{ marginBottom: spacing.md }}>
      {label ? <FieldLabel>{label}</FieldLabel> : null}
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
            const raw = formatMoneyInputLive(typed);
            onChangeMinor(raw, raw.trim() === "" ? null : parseAmountExpression(raw));
          }}
          keyboardType={expression ? "numbers-and-punctuation" : "decimal-pad"}
          inputMode={expression ? "text" : "decimal"}
          placeholder={examplePlaceholder(placeholder ?? example)}
          style={{ ...appType.moneyInput, paddingRight: controlSize.minimumTarget + spacing.sm, ...(refusal ? { borderColor: palette.error } : null) }}
        />
        {disabled ? null : (
          <Pressable
            ref={calculator}
            accessibilityRole="button"
            accessibilityLabel={tr.a11y.openCalculator}
            accessibilityHint={name}
            onPress={() => setCalculating(true)}
            style={(state) => fieldAccessoryStyle(palette, state)}
          >
            <CalculatorIcon accessible={false} size={iconSize.control} color={palette.textSecondary} strokeWidth={iconStroke.regular} />
          </Pressable>
        )}
      </Animated.View>
      {refusal ? <FieldError text={refusal} /> : null}
      {calculating ? (
        <CalculatorModal
          returnFocusRef={calculator}
          onClose={() => setCalculating(false)}
          onResult={(major) => {
            const minor = majorToMinor(major);
            if (minor != null) onChangeMinor(formatMinorInput(minor), minor);
          }}
        />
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
      {open ? <SelectOptions label={label} options={options} value={value} onChange={onChange} onCreate={onCreate} onClose={() => setOpen(false)} returnFocusRef={face} /> : null}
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

/** A field with Cancel and Save under it, so what is edited keeps the row's full width. */
export function InlineEditRow({ field, onCancel, onSave, saveDisabled }: { field: ReactNode; onCancel: () => void; onSave: () => void; saveDisabled?: boolean }) {
  return (
    <View style={{ gap: spacing.sm, paddingVertical: spacing.sm }}>
      {field}
      <Row gap={spacing.sm} style={{ justifyContent: "flex-end" }}>
        <Button label={tr.common.cancel} size="sm" variant="ghost" onPress={onCancel} />
        <Button label={tr.common.save} size="sm" variant="secondary" disabled={saveDisabled} onPress={onSave} />
      </Row>
    </View>
  );
}

/** A switch under a record's row: a quiet line says what it does, its spoken name whose it is. */
export function NamedToggle({ name, text, value, onValueChange }: { name: string; text: string; value: boolean; onValueChange: (value: boolean) => void }) {
  return (
    <Spread style={{ gap: spacing.sm }}>
      <Body muted style={{ flex: 1, fontSize: type.small.fontSize }}>{text}</Body>
      <Toggle label={`${name} · ${text}`} value={value} onValueChange={onValueChange} />
    </Spread>
  );
}
