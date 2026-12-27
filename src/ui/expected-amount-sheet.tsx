import { useState } from "react";
import { Text, View } from "react-native";
import { Amount, Body, MoneyField } from "./components";
import { FormSheet } from "../kit/ui/sheets";
import { formatMinorCompact } from "../domain/money";
import { tr } from "../i18n/tr";
import { spacing, type, useTheme } from "./theme";

/** The amount an upcoming payment turned out to be, for Durum and Yaklaşan. */
export function ExpectedAmountSheet({
  currency,
  currentMinor,
  isEstimated,
  onSave,
  onClose,
  onError,
}: {
  currency: string;
  currentMinor: number;
  isEstimated: boolean;
  onSave: (amountMinor: number) => void | Promise<void>;
  onClose: () => void;
  onError?: (error: unknown) => void;
}) {
  const { palette } = useTheme();
  const [amountRaw, setAmountRaw] = useState("");
  const [amountMinor, setAmountMinor] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [attempted, setAttempted] = useState(false);

  const save = async () => {
    if (saving) return;
    if (amountMinor == null || amountMinor <= 0) return setAttempted(true);
    setSaving(true);
    try {
      await onSave(amountMinor);
      onClose();
    } catch (error) {
      onError?.(error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormSheet title={tr.subs.amountEntryTitle} visible dirty={amountRaw.trim() !== ""} onClose={onClose} onSave={() => void save()} saving={saving}>
      <Body muted style={{ marginTop: spacing.xs, marginBottom: spacing.lg }}>{tr.subs.amountEntryHint}</Body>
      {/* 0 is the "no estimate entered" sentinel for a still-estimated
          row — a real ₺0,00 never reaches this sheet, so there is
          nothing to compare the invoice against yet. */}
      {isEstimated && currentMinor === 0 ? null : (
        <View
          accessible
          accessibilityRole="text"
          accessibilityLabel={`${isEstimated ? tr.subs.estimatedAmount : tr.subs.currentAmount}: ${formatMinorCompact(currentMinor, currency)}`}
          style={{ marginBottom: spacing.md }}
        >
          <Text style={[type.small, { color: palette.textSecondary }]}>{isEstimated ? tr.subs.estimatedAmount : tr.subs.currentAmount}</Text>
          <Amount minor={currentMinor} currency={currency} colorized={false} style={{ marginTop: 2, textAlign: "left" }} />
        </View>
      )}
      <MoneyField
        label={`${tr.subs.amountEntryTitle} · ${currency}`}
        value={amountRaw}
        error={attempted && !(amountMinor != null && amountMinor > 0) ? tr.required.amount : null}
        placeholder={currentMinor === 0 ? undefined : formatMinorCompact(currentMinor, currency)}
        onChangeMinor={(raw, minor) => {
          setAmountRaw(raw);
          setAmountMinor(minor);
        }}
      />
    </FormSheet>
  );
}
