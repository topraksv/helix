import { useState } from "react";
import { View } from "react-native";
import Banknote from "lucide-react-native/icons/banknote";
import Check from "lucide-react-native/icons/check";
import { Redirect, useRouter } from "expo-router";
import { setupInvestments } from "../../../data/repo";
import { useInvestmentProfilesState, useUserId } from "../../../data/hooks";
import { todayISO } from "../../../domain/calendar";
import { userMessage } from "../../../kit/domain/user-error";
import { tr } from "../../../i18n/tr";
import { scheduleSync } from "../../../sync/engine";
import { DateField } from "../../../kit/ui/date-field";
import { Body, Button, Card, DataStateNotice, FieldNote, MoneyField, PanelHeader, Screen } from "../../../ui/components";
import { navigateBack } from "../../../kit/ui/navigation";
import { useDirtyExitGuard, useDraftDirty } from "../../../kit/ui/dirty-exit";
import { spacing, type } from "../../../ui/theme";
import { appError } from "../../../kit/ui/dialog";

export default function InvestmentSetupScreen() {
  const router = useRouter();
  const userId = useUserId();
  const profilesState = useInvestmentProfilesState();
  const profile = profilesState.data[0];
  const [date, setDate] = useState(todayISO());
  const [cashRaw, setCashRaw] = useState("");
  const [cashMinor, setCashMinor] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const { allowExit } = useDirtyExitGuard(useDraftDirty(JSON.stringify({ date, cashRaw }), true) && !busy);

  // Empty is the common answer — nothing set aside yet — and means zero, not "not filled in".
  const openingCashMinor = cashRaw.trim() === "" ? 0 : cashMinor;
  const save = async () => {
    if (busy || openingCashMinor == null || openingCashMinor < 0) return;
    setBusy(true);
    try {
      await setupInvestments(userId, { startedOn: date, openingCashMinor });
      scheduleSync(userId);
      // One way out, to the wallet, whose first action is defining a product.
      allowExit(() => navigateBack(router, "/(tabs)/investments"));
    } catch (error) {
      setBusy(false);
      void appError(userMessage(error, tr.errors.saveFailed));
    }
  };

  if (profilesState.updatedAt == null) {
    return (
      <Screen title={tr.investments.setupTitle} back="/(tabs)/investments">
        <DataStateNotice status={profilesState.status} retry={profilesState.retry} />
      </Screen>
    );
  }
  // Still busy after its own save: the redirect would lay a second Investments over the one `allowExit` goes back to.
  if (profile && !busy) return <Redirect href="/(tabs)/investments" />;

  return (
    <Screen title={tr.investments.setupTitle} back="/(tabs)/investments">
      <Card>
        <PanelHeader icon={Banknote} title={tr.investments.setupDetails} description={tr.investments.setupDetailsHint} />
        <MoneyField
          testID="investment-opening-cash"
          label={tr.investments.openingCash}
          value={cashRaw}
          placeholder={tr.placeholders.example("0")}
          onChangeMinor={(raw, minor) => {
            setCashRaw(raw);
            setCashMinor(minor);
          }}
        />
        <FieldNote note={tr.investments.startedOnHint}>
          <View style={{ marginBottom: spacing.md }}>
            <DateField label={tr.investments.startedOn} value={date} onChange={setDate} max={todayISO()} />
          </View>
        </FieldNote>
      </Card>

      <Body muted style={{ ...type.small, marginBottom: spacing.lg }}>{tr.investments.setupWithExistingHint}</Body>
      <Button icon={Check} label={tr.investments.setupAction} loading={busy} onPress={() => void save()} />
    </Screen>
  );
}
