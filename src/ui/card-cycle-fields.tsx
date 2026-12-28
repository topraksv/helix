/** A credit card's statement and due days as one control (spec §3.7), shared by settings, onboarding and the importer so every entry path applies the same pairing rule. */

import { Text, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import {
  CARD_CYCLE_GRACE,
  cardCycleGraceDays,
  isCardCycleDayConflict,
  isValidCardCycleGrace,
  refusedCardCycleDays,
  cardCycleProgress,
  daysUntilStatementClose,
  isValidCardCycle,
} from "../domain/card-statements";
import { MONTH_END_DAY, todayISO } from "../domain/calendar";
import { tr } from "../i18n/tr";
import { Body, Button, Row, Select } from "./components";
import { radius as badgeRadius, spacing, type, useTheme, weight } from "./theme";

/**
 * When the countdown starts warning, in days.
 *
 * Three: a card statement closing inside three days is the window in which a
 * purchase's statement — and so its due date, a month away — actually changes
 * on the buyer. Outside it the number is information; inside it, it is a
 * decision.
 */
const CYCLE_CLOSING_SOON = 3;

/** Every day either field can hold, so a refusal can be shown rather than hidden. */
const ALL_MONTH_DAYS = Array.from({ length: MONTH_END_DAY }, (_, index) => index + 1);

export function cardCycleError(statementDay: number | null, dueDay: number | null): string | null {
  if (isCardCycleDayConflict(statementDay, dueDay)) return tr.sources.cycleSameDay;
  if (!isValidCardCycleGrace(statementDay, dueDay)) return tr.sources.cycleGraceInvalid(CARD_CYCLE_GRACE.max);
  return null;
}

/**
 * One day, picked from one list. Quick-day chips, a month-end card and a typed
 * field were three ways to say the same number, and a newcomer could not tell
 * which one counted. A day that cannot pair with the other field is left out
 * of the list, since a dropdown has no row to keep aligned.
 */
function CycleDaySelect({ label, value, onChange, refused, error }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  refused: readonly number[];
  error: string | null;
}) {
  return (
    <Select<string>
      label={label}
      placeholder={tr.sources.cycleDayPlaceholder}
      options={ALL_MONTH_DAYS.filter((day) => !refused.includes(day)).map((day) => ({ value: String(day), label: tr.sources.cycleDayOption(day) }))}
      value={value.trim() === "" ? null : value}
      onChange={onChange}
      error={error}
    />
  );
}

export function CardCycleFields({
  statementDayValue,
  dueDayValue,
  onStatementDayChange,
  onDueDayChange,
  attempted = false,
}: {
  statementDayValue: string;
  dueDayValue: string;
  onStatementDayChange: (value: string) => void;
  onDueDayChange: (value: string) => void;
  /** After a refused save, an empty day is marked as missing. */
  attempted?: boolean;
}) {
  const statementDay = statementDayValue.trim() === "" ? null : Number(statementDayValue);
  const dueDay = dueDayValue.trim() === "" ? null : Number(dueDayValue);
  const error = cardCycleError(statementDay, dueDay);
  // Each field refuses exactly the days that could not pair with what the OTHER
  // field already holds. Shown and disabled, never removed: dropping an option
  // shortens one column's chip row while the other keeps its own, and the two
  // fields stop sharing a baseline.
  const refusedStatementDays = refusedCardCycleDays(dueDay, "statement", ALL_MONTH_DAYS);
  const refusedDueDays = refusedCardCycleDays(statementDay, "due", ALL_MONTH_DAYS);
  // The gap itself, said in days. It is the fact the two fields exist to
  // express and the one neither of them shows on its own.
  const grace = statementDay != null && dueDay != null && error == null
    ? cardCycleGraceDays(statementDay, dueDay)
    : null;

  return (
    <>
      <Row style={{ alignItems: "flex-start" }}>
        <View style={{ flex: 1 }}>
          <CycleDaySelect
            label={tr.sources.statementDay}
            value={statementDayValue}
            onChange={onStatementDayChange}
            refused={refusedStatementDays}
            error={error ?? (attempted && statementDay == null ? tr.required.day : null)}
          />
        </View>
        <View style={{ flex: 1 }}>
          <CycleDaySelect
            label={tr.sources.dueDay}
            value={dueDayValue}
            onChange={onDueDayChange}
            refused={refusedDueDays}
            error={error ?? (attempted && dueDay == null ? tr.required.day : null)}
          />
        </View>
      </Row>
      <Body muted style={{ ...type.small, marginBottom: spacing.md }}>
        {grace != null ? tr.sources.cycleExplained(statementDay!, dueDay!, grace) : tr.sources.cycleExample}
      </Body>
    </>
  );
}

/**
 * How long this card's open statement has left, as a countdown the ring fills.
 *
 * The two days are already printed beside it and stay there — this answers the
 * question they leave open: whether a purchase made now lands on the statement
 * about to close or the next one.
 *
 * Drawn, never animated. It moves once a day, and motion at that rate is a
 * flicker on mount rather than something anyone perceives as movement.
 */
export function CardCycleRing({
  statementDay,
  dueDay,
  size = 14,
}: {
  statementDay: number | null;
  dueDay: number | null;
  size?: number;
}) {
  const { palette } = useTheme();
  const cycle = { statementDay, dueDay };
  if (!isValidCardCycle(cycle)) return null;
  const today = todayISO();
  const progress = cardCycleProgress(today, cycle);
  const daysLeft = daysUntilStatementClose(today, cycle);
  // Amber only in the last CYCLE_CLOSING_SOON days.
  const closing = daysLeft <= CYCLE_CLOSING_SOON;
  const colors = closing
    ? { bg: palette.warning + "1F", fg: palette.warningText }
    : { bg: palette.surfaceAlt, fg: palette.textSecondary };
  const stroke = 2.5;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  return (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel={tr.sources.cycleDaysLeft(daysLeft)}
      // The Badge primitive's own box, token for token. It is not `Badge`
      // itself because a Badge draws a Lucide glyph and this mark is an arc
      // whose length is the datum — there is no icon to pass it.
      style={{
        backgroundColor: colors.bg,
        borderRadius: badgeRadius.full,
        paddingHorizontal: spacing.sm + 2,
        paddingVertical: 3,
        flexDirection: "row",
        alignItems: "center",
        gap: spacing.xs,
      }}
    >
      <Svg width={size} height={size}>
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke={colors.fg + "40"}
          strokeWidth={stroke}
          fill="none"
        />
        {/* Starts at the top and fills clockwise: the twelve-o'clock start is
            the only one a reader does not have to be told about. */}
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke={colors.fg}
          strokeWidth={stroke}
          fill="none"
          strokeLinecap="round"
          strokeDasharray={`${circumference * progress} ${circumference}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </Svg>
      <Text style={[type.small, { color: colors.fg, fontWeight: weight.medium, flexShrink: 1 }]}>
        {tr.sources.cycleDaysLeft(daysLeft)}
      </Text>
    </View>
  );
}

/** Stands where a card without its two days was chosen, with the way to the screen that completes it. */
export function CardCycleMissing({ onOpen }: { onOpen: () => void }) {
  return (
    <View style={{ alignItems: "flex-start", gap: spacing.xs, marginBottom: spacing.md }}>
      <Body muted style={type.small}>{tr.tx.cardCycleMissing}</Body>
      <Button size="sm" variant="secondary" label={tr.settings.sources} onPress={onOpen} />
    </View>
  );
}
