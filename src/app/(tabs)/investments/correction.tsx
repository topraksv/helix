import { useMemo, useRef, useState } from "react";
import { View } from "react-native";
import ArrowUpFromLine from "lucide-react-native/icons/arrow-up-from-line";
import Landmark from "lucide-react-native/icons/landmark";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { removeInvestmentProductHistory } from "../../../data/repo";
import { useInvestmentWorkspaceState, useUserId } from "../../../data/hooks";
import { todayISO } from "../../../domain/calendar";
import { InvestmentDomainError } from "../../../domain/investments";
import { formatMinorCompact } from "../../../domain/money";
import { singleParam } from "../../../domain/route-params";
import { userMessage } from "../../../kit/domain/user-error";
import { tr } from "../../../i18n/tr";
import { scheduleSync } from "../../../sync/engine";
import { Body, Card, DataStateNotice, Divider, EmptyState, ListRow, PanelHeader, Screen, SectionHeader } from "../../../ui/components";
import { useOperationGuard } from "../../../ui/operation-guard";
import { spacing } from "../../../ui/theme";
import { appError } from "../../../kit/ui/dialog";
import { HoldButton } from "../../../kit/ui/hold-button";

function correctionError(error: unknown): string {
  if (!(error instanceof InvestmentDomainError)) return userMessage(error, tr.errors.deleteFailed);
  if (error.code === "insufficient_cash") return tr.investments.correctionNeedsTransfer;
  if (error.code === "invalid_operation") return tr.investments.correctionInvalidSelection;
  return userMessage(error, tr.errors.deleteFailed);
}

export default function InvestmentCorrectionScreen() {
  const productId = singleParam(useLocalSearchParams<{ productId?: string | string[] }>().productId);
  const router = useRouter();
  const userId = useUserId();
  const operationGuard = useOperationGuard();
  const { profilesState, productsState, operationsState, transactionsState, categoriesState, personsState, status, ready, retry } = useInvestmentWorkspaceState();
  const [selectedTransferIds, setSelectedTransferIds] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  // SQLite subscriptions may publish the tombstone before the awaited write
  // resumes. Remember this deliberate removal synchronously, so the stale-link
  // Redirect below cannot dispatch alongside the stack pop on native.
  const removalCompleted = useRef(false);
  const removalProductName = useRef<string | null>(null);
  const profile = profilesState.data[0];
  const product = productsState.data.find((candidate) => candidate.id === productId);
  const productName = product?.name ?? removalProductName.current;
  const productOperations = useMemo(
    () => operationsState.data
      .filter((operation) => operation.productId === productId)
      .sort((a, b) => a.operationDate.localeCompare(b.operationDate) || a.id.localeCompare(b.id)),
    [operationsState.data, productId],
  );
  const candidates = useMemo(() => {
    if (!profile) return [];
    const firstSaleDate = productOperations.find((operation) => operation.kind === "sell")?.operationDate;
    if (!firstSaleDate) return [];
    const transferCategoryIds = new Set(
      categoriesState.data
        .filter((category) => category.deletedAt == null && category.isTransfer)
        .map((category) => category.id),
    );
    const selfPersonIds = new Set(
      personsState.data.filter((person) => person.deletedAt == null && person.isSelf).map((person) => person.id),
    );
    return transactionsState.data
      .filter((transaction) =>
        transaction.deletedAt == null
        && transaction.type === "transfer"
        && transaction.status === "realized"
        && transaction.amountTryMinor < 0
        && transaction.effectiveDate >= firstSaleDate
        && transaction.effectiveDate >= profile.startedOn
        && transaction.effectiveDate <= todayISO()
        && transaction.categoryId != null
        && transferCategoryIds.has(transaction.categoryId)
        && selfPersonIds.has(transaction.personId),
      )
      .sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate) || b.id.localeCompare(a.id));
  }, [categoriesState.data, personsState.data, productOperations, profile, transactionsState.data]);
  const categoryById = useMemo(
    () => new Map(categoriesState.data.map((category) => [category.id, category])),
    [categoriesState.data],
  );

  const toggleTransfer = (id: string) => {
    setSelectedTransferIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const remove = async () => {
    if (!productId || !product || busy) return;
    const transferIds = [...selectedTransferIds];
    await operationGuard.run(async () => {
      setBusy(true);
      removalCompleted.current = true;
      removalProductName.current = product.name;
      try {
        const removed = await removeInvestmentProductHistory(userId, productId, transferIds);
        if (!removed) {
          removalCompleted.current = false;
          removalProductName.current = null;
          return;
        }
        scheduleSync(userId);
        // This is a completed correction, not Back: unwind only this nested
        // investment stack. A direct link has no stack history, so replace its
        // deterministic parent instead of leaving the correction on screen.
        if (router.canDismiss()) router.dismissAll();
        else router.replace("/(tabs)/investments");
      } catch (error) {
        removalCompleted.current = false;
        removalProductName.current = null;
        void appError(correctionError(error));
      } finally {
        setBusy(false);
      }
    });
  };

  const waiting = (
    <Screen title={tr.investments.removeProductHistoryTitle} back="/(tabs)/investments">
      <DataStateNotice status={status} retry={retry} />
    </Screen>
  );
  if (!ready) return waiting;
  if (!removalCompleted.current && (!profile || !productId || !productName)) return <Redirect href="/(tabs)/investments" />;
  if (!profile || !productId || !productName) return waiting;

  return (
    <Screen title={tr.investments.removeProductHistoryTitle} back="/(tabs)/investments">
      <Card>
        <PanelHeader icon={TriangleAlert} title={productName} description={tr.investments.removeProductHistoryLead(productName)} />
        <Body>{tr.investments.removeProductHistorySummary(productOperations.length)}</Body>
      </Card>

      <SectionHeader description={tr.investments.correctionTransfersHint}>{tr.investments.correctionTransfers}</SectionHeader>
      {candidates.length === 0 ? (
        <EmptyState icon={Landmark} title={tr.investments.correctionNoTransfers} hint={tr.investments.correctionNoTransfersHint} />
      ) : (
        <Card rows>
          {candidates.map((transaction, index) => (
            <View key={transaction.id} testID={`investment-correction-transfer-${transaction.id}`}>
              {index > 0 ? <Divider flush /> : null}
              <ListRow
                icon={ArrowUpFromLine}
                title={tr.investments.correctionTransferLabel(transaction.effectiveDate, (transaction.categoryId ? categoryById.get(transaction.categoryId)?.name : null) ?? tr.investments.refundShort)}
                subtitle={tr.investments.correctionTransferAmount(formatMinorCompact(Math.abs(transaction.amountTryMinor)))}
                selected={selectedTransferIds.has(transaction.id)}
                onPress={() => toggleTransfer(transaction.id)}
              />
            </View>
          ))}
        </Card>
      )}

      {/* What goes, said where the button is held: there is no undo to offer after it. */}
      <Body style={{ marginTop: spacing.sm, marginBottom: spacing.md }}>
        {tr.investments.removeProductHistoryBody(productName, productOperations.length, selectedTransferIds.size)}
      </Body>
      <HoldButton label={tr.investments.removeProductHistoryAction} disabled={busy} onDone={() => void remove()} />
    </Screen>
  );
}
