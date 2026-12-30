/**
 * One card statement: what is on it, what has been paid, and a payment made by
 * hand (spec §3.7).
 *
 * A statement nobody records a payment for is paid in full on its due date,
 * which is how every card charge already reaches the balance. The first payment
 * recorded here ends that assumption for this statement alone, so the form says
 * so before it is used rather than after.
 */

import { type ReactElement, useState } from "react";
import { View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import CreditCard from "lucide-react-native/icons/credit-card";
import ReceiptText from "lucide-react-native/icons/receipt-text";
import Trash from "lucide-react-native/icons/trash";
import Wallet from "lucide-react-native/icons/wallet";
import { addStatementPayment, deleteStatementPayment, restoreStatementPayment, StatementPaymentTooLargeError } from "../data/repo";
import {
  useAllTransactionsState,
  useCardSettlement,
  useCategoriesState,
  useCreditCardStatementsState,
  usePersonsState,
  useSourcesState,
  useStatementPaymentsState,
  useUserId,
} from "../data/hooks";
import { combineLiveStates } from "../data/live-state";
import { statementTotals, type StatementSettlement } from "../domain/card-statements";
import { type ISODate, type MonthKey, todayISO } from "../domain/calendar";
import { formatMinorCompact } from "../domain/money";
import { financialFlow } from "../domain/transactions";
import type { StatementPaymentKind, TxLike } from "../domain/types";
import { installmentDisplayTitle } from "../domain/installments";
import { dateLabel, monthLabel, tr } from "../i18n/tr";
import { INPUT_LIMITS } from "../domain/input";
import { DateField } from "../kit/ui/date-field";
import { HeroFigure } from "../kit/ui/figure";
import { radioGroupKeys } from "../kit/ui/keys";
import { TileGrid } from "../kit/ui/tiles";
import { Amount, Body, Button, Card, CardActions, CardList, CardListSkeleton, ChoiceTile, DataGateScreen, DataStateNotice, EmptyState, IconButton, ListRow, MoneyField, MonthStepper, PanelHeader, Row, Screen, SectionHeader, Select, StatusPill, TextField } from "../ui/components";
import { useDirtyExitGuard, useDraftDirty } from "../kit/ui/dirty-exit";
import { useOperationGuard } from "../ui/operation-guard";
import { appType, optionTile, spacing, type } from "../ui/theme";
import { shouldUseTripleTileGrid } from "../ui/responsive";
import { useContentWidth } from "../ui/viewport";
import { scheduleSync } from "../sync/engine";
import { devError } from "../services/logger";
import { appError } from "../kit/ui/dialog";
import { showUndo } from "../kit/ui/undo";
import { successNotice, warningNotice } from "../kit/ui/haptics";

type Statement = ReturnType<typeof useCreditCardStatementsState>["data"][number];
type Source = ReturnType<typeof useSourcesState>["data"][number];
type Payment = ReturnType<typeof useStatementPaymentsState>["data"][number];

const KINDS: StatementPaymentKind[] = ["full", "minimum", "partial"];

/** The badge a statement wears: what was recorded, else what is assumed. */
function statementBadge(settled: StatementSettlement | undefined, dueDate: string, today: string) {
  if (settled) return { text: tr.cardStatement.state[settled.state], tone: settled.state === "full" ? "ok" as const : "warning" as const };
  return dueDate <= today
    ? { text: tr.cardStatement.stateAssumed, tone: "muted" as const }
    : { text: tr.cardStatement.stateOpen, tone: "primary" as const };
}

/** What is still to be paid leads, but on a statement past its day that counts as paid, with no payment recorded: it asks for nothing. */
function statementFigures(card: string, month: string, { chargesMinor, paidMinor, remainingMinor }: ReturnType<typeof statementTotals>, settled: StatementSettlement | undefined, due: boolean) {
  const [total, paid, left] = [chargesMinor, paidMinor, remainingMinor].map((minor) => formatMinorCompact(minor)) as [string, string, string];
  const words = tr.cardStatement;
  const paidPart = { label: words.paid, value: paid };
  return settled || due
    ? { eyebrow: words.leftTitle(card, month), value: left, label: left, trio: [{ label: words.total, value: total }, paidPart] }
    : { eyebrow: words.periodTitle(card, month), value: total, label: total, trio: [paidPart, { label: words.remaining, value: left }] };
}

/** The sentence under the badge: what the recorded payments did to the balance. */
function statementHint(settled: StatementSettlement | undefined): string {
  if (!settled) return tr.cardStatement.assumptionHint;
  return settled.paidInFullOn
    ? tr.cardStatement.fullHint(dateLabel(settled.paidInFullOn))
    : tr.cardStatement.owedHint(formatMinorCompact(settled.remainingMinor));
}

/** The card the screen shows: the one chosen, else the one a row handed over, else the first. */
function pickCard(cards: Source[], cardChoice: string | null, handedOver: string | undefined): Source | undefined {
  return cards.find((candidate) => candidate.id === cardChoice)
    ?? cards.find((candidate) => candidate.id === handedOver)
    ?? cards[0];
}

/**
 * The statement month the screen shows: the one chosen, else the statement a
 * row handed over — until another card is chosen — else the next one still to
 * be paid, else the last there is.
 */
function openingMonth(
  statements: Statement[],
  handedOverId: string | undefined,
  cardChosen: boolean,
  monthChoice: MonthKey | null,
  today: string,
): MonthKey | null {
  if (monthChoice) return monthChoice;
  const handedOver = cardChosen ? undefined : statements.find((statement) => statement.id === handedOverId);
  const opening = handedOver ?? statements.find((statement) => statement.dueDate >= today) ?? statements.at(-1);
  return opening?.periodMonth ?? null;
}

function StatementDetail({
  statement,
  cardName,
  charges,
  payments,
  categoryName,
  notes,
}: {
  statement: Statement;
  cardName: string;
  charges: TxLike[];
  payments: Payment[];
  categoryName: (id: string | null) => string;
  notes: ReadonlyMap<string, string | null | undefined>;
}) {
  const userId = useUserId();
  const router = useRouter();
  const operationGuard = useOperationGuard();
  const { byStatement } = useCardSettlement();
  const today = todayISO();
  const tripleTiles = shouldUseTripleTileGrid(useContentWidth());
  const { chargesMinor, paidMinor, remainingMinor } = statementTotals(charges, payments);
  const settled = byStatement.get(statement.id);

  const [kind, setKind] = useState<StatementPaymentKind>("full");
  const [amountRaw, setAmountRaw] = useState("");
  const [amountMinor, setAmountMinor] = useState<number | null>(null);
  const [paidOn, setPaidOn] = useState<ISODate>(today);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  // This form saves in place and clears itself rather than navigating, so it
  // needs no `allowExit`: the reset below puts the draft back at its baseline,
  // which is what makes the guard quiet again after a payment.
  const dirty = useDraftDirty(JSON.stringify({ kind, amountRaw, paidOn, note }), true) && !busy;
  useDirtyExitGuard(dirty);
  // A full payment is whatever is still owed; asking for the figure would only
  // invite one that is a kuruş off and quietly records a partial payment.
  const payMinor = kind === "full" ? remainingMinor : amountMinor;
  const valid = payMinor != null && payMinor > 0 && payMinor <= remainingMinor;
  const [attempted, setAttempted] = useState(false);
  const [saved, setSaved] = useState(false);
  if (saved && dirty) setSaved(false);

  const kindLabel: Record<StatementPaymentKind, string> = {
    full: tr.cardStatement.kindFull,
    minimum: tr.cardStatement.kindMinimum,
    partial: tr.cardStatement.kindPartial,
  };
  const kindHint: Record<StatementPaymentKind, string> = {
    full: tr.cardStatement.kindFullHint(formatMinorCompact(remainingMinor)),
    minimum: tr.cardStatement.kindMinimumHint,
    partial: tr.cardStatement.kindPartialHint,
  };
  const badge = statementBadge(settled, statement.dueDate, today);
  const hint = statementHint(settled);

  // The button stays live: a refused press marks the amount instead.
  const save = async () => {
    if (busy) return;
    if (!valid) return setAttempted(true);
    await operationGuard.run(async () => {
      setBusy(true);
      try {
        const id = await addStatementPayment(userId, {
          statementId: statement.id,
          paidOn,
          amountMinor: payMinor,
          kind,
          note: note.trim() || null,
        });
        scheduleSync(userId);
        setKind("full");
        setAmountRaw("");
        setAmountMinor(null);
        setNote("");
        // The date belongs to the payment just recorded, not to the next one,
        // and leaving it behind is also what would keep the exit guard above
        // warning about a form that no longer holds anything.
        setPaidOn(today);
        // Paying the last of it takes the button away, and an undo would bring it back ticking.
        setSaved(payMinor < remainingMinor);
        if (payMinor === remainingMinor) successNotice();
        showUndo(tr.cardStatement.saved, () => deleteStatementPayment(userId, id).then(() => scheduleSync(userId)));
      } catch (error) {
        devError("card-statement.pay", error);
        void appError(error instanceof StatementPaymentTooLargeError
            ? tr.cardStatement.tooLarge(formatMinorCompact(error.remainingMinor))
            : tr.errors.saveFailed);
      } finally {
        setBusy(false);
      }
    });
  };

  const remove = (payment: Payment) => {
    void operationGuard.run(async () => {
      try {
        const snapshot = await deleteStatementPayment(userId, payment.id);
        scheduleSync(userId);
        if (snapshot) {
          warningNotice();
          showUndo(tr.cardStatement.deleted, () => restoreStatementPayment(userId, snapshot).then(() => scheduleSync(userId)), "warning");
        }
      } catch (error) {
        devError("card-statement.delete", error);
        void appError(tr.errors.saveFailed);
      }
    });
  };

  return (
    <>
      <View style={{ marginBottom: spacing.lg }}>
        <HeroFigure
          {...statementFigures(cardName, monthLabel(statement.periodMonth), { chargesMinor, paidMinor, remainingMinor }, settled, statement.dueDate > today)}
          pill={<StatusPill label={badge.text} tone={badge.tone} />}
          action={(
            <View style={{ gap: spacing.sm }}>
              <Body style={type.label}>{tr.cardStatement.dates(dateLabel(statement.statementDate), dateLabel(statement.dueDate))}</Body>
              <Body muted style={type.small}>{hint}</Body>
              <Button
                icon={CreditCard}
                variant="secondary"
                label={tr.cardStatement.showInstallments}
                onPress={() => router.push({ pathname: "/installments", params: { card: statement.paymentSourceId } })}
              />
            </View>
          )}
        />
      </View>

      <Card>
        <PanelHeader icon={Wallet} title={tr.cardStatement.addTitle} description={tr.cardStatement.addHint} />
        {remainingMinor === 0 ? (
          <Body muted>{tr.cardStatement.nothingLeft}</Body>
        ) : (
          <>
            <View role="radiogroup" {...radioGroupKeys()} accessibilityLabel={tr.cardStatement.addTitle} style={{ marginBottom: spacing.md }}>
              <TileGrid wanted={tripleTiles ? 3 : 1}>
                {KINDS.map((value) => (
                  <ChoiceTile key={value} label={kindLabel[value]} description={kindHint[value]} selected={kind === value} onPress={() => setKind(value)} layout={tripleTiles ? "stack" : "row"} minHeight={optionTile.minHeight} />
                ))}
              </TileGrid>
            </View>
            {kind === "full" ? null : (
              <MoneyField
                label={tr.cardStatement.amount}
                value={amountRaw}
                onChangeMinor={(raw, minor) => {
                  setAmountRaw(raw);
                  setAmountMinor(minor);
                }}
                error={amountMinor != null && amountMinor > remainingMinor
                  ? tr.cardStatement.tooLarge(formatMinorCompact(remainingMinor))
                  : attempted && !(amountMinor != null && amountMinor > 0) ? tr.required.amount : null}
              />
            )}
            <View style={{ marginBottom: spacing.md }}>
              <DateField label={tr.cardStatement.paidOn} value={paidOn} onChange={setPaidOn} max={today} />
            </View>
            <TextField label={tr.cardStatement.note} value={note} onChangeText={setNote} maxLength={INPUT_LIMITS.text} style={{ marginBottom: spacing.md }} />
            <CardActions label={tr.cardStatement.save} onSave={() => void save()} loading={busy} done={saved} />
          </>
        )}
      </Card>

      <RowsSection
        title={tr.cardStatement.paymentsTitle}
        empty={tr.cardStatement.paymentsEmpty}
        items={payments}
        renderItem={(payment) => (
          <ListRow
            title={kindLabel[payment.kind]}
            subtitle={[dateLabel(payment.paidOn), payment.note].filter(Boolean).join(" · ")}
            right={(
              <Row gap={spacing.sm}>
                <Amount minor={payment.amountMinor} colorized={false} style={[appType.amountCell, { textAlign: "right" }]} />
                <IconButton
                  icon={Trash}
                  tone="danger"
                  label={`${tr.common.delete} · ${formatMinorCompact(payment.amountMinor)}`}
                  onPress={() => remove(payment)}
                />
              </Row>
            )}
          />
        )}
      />
      <RowsSection
        title={tr.cardStatement.chargesTitle}
        empty={tr.cardStatement.chargesEmpty}
        items={charges}
        renderItem={(tx) => (
          <ListRow
            // The shop, where the record says it; its item then moves under it.
            title={installmentDisplayTitle(null, notes.get(tx.id), categoryName(tx.categoryId))}
            subtitle={tr.common.joined(notes.get(tx.id) ? categoryName(tx.categoryId) : undefined, dateLabel(tx.purchaseDate ?? tx.effectiveDate))}
            right={<Amount minor={financialFlow(tx).amountTryMinor} colorized={false} style={[appType.amountCell, { textAlign: "right" }]} />}
          />
        )}
      />
    </>
  );
}

/** A named list, or under its name the line that says it has no rows. */
function RowsSection<T extends { id: string }>({ title, empty, items, renderItem }: { title: string; empty: string; items: T[]; renderItem: (item: T) => ReactElement }) {
  const none = items.length === 0;
  return (
    <>
      <SectionHeader description={none ? empty : undefined}>{title}</SectionHeader>
      {none ? null : <CardList items={items} keyExtractor={(item) => item.id} renderItem={renderItem} />}
    </>
  );
}

export default function CardStatementScreen() {
  const params = useLocalSearchParams<{ card?: string; statement?: string }>();
  const router = useRouter();
  const sourcesState = useSourcesState();
  const personsState = usePersonsState();
  const statementsState = useCreditCardStatementsState();
  const paymentsState = useStatementPaymentsState();
  const categoriesState = useCategoriesState();
  const transactionsState = useAllTransactionsState();
  const { transactions } = useCardSettlement();
  const { status, ready, retry } = combineLiveStates([sourcesState, personsState, statementsState, paymentsState, categoriesState, transactionsState]);
  const [cardChoice, setCardChoice] = useState<string | null>(null);
  const [monthChoice, setMonthChoice] = useState<MonthKey | null>(null);

  if (!ready) return <DataGateScreen title={tr.cardStatement.title} back="/(tabs)" status={status} retry={retry} skeleton={<CardListSkeleton />} />;

  // Only the owner's own cards: a watched card's charges never reach this
  // balance, so there is nothing a payment of them could change.
  const selfIds = new Set(personsState.data.filter((person) => person.isSelf).map((person) => person.id));
  const cards = sourcesState.data.filter((source) => source.type === "credit_card" && selfIds.has(source.personId));
  const seeded = statementsState.data.find((statement) => statement.id === params.statement);
  const card = pickCard(cards, cardChoice, seeded?.paymentSourceId ?? params.card);
  const statements = statementsState.data
    .filter((statement) => statement.paymentSourceId === card?.id)
    .sort((a, b) => a.periodMonth.localeCompare(b.periodMonth));
  const month = openingMonth(statements, params.statement, cardChoice != null, monthChoice, todayISO());
  const statement = statements.find((candidate) => candidate.periodMonth === month) ?? null;
  const categoryNames = new Map(categoriesState.data.map((category) => [category.id, category.name]));

  return (
    <Screen title={tr.cardStatement.title} back="/(tabs)">
      <DataStateNotice status={status} retry={retry} />
      {!card ? (
        <EmptyState
          icon={CreditCard}
          title={tr.cardStatement.noCards}
          hint={tr.cardStatement.noCardsHint}
          action={<Button label={tr.settings.sources} onPress={() => router.push("/payment-sources")} />}
        />
      ) : (
        <>
          {cards.length > 1 ? (
            <Select
              label={tr.cardStatement.card}
              options={cards.map((candidate) => ({ value: candidate.id, label: candidate.name }))}
              value={card.id}
              onChange={(value) => {
                setCardChoice(value);
                setMonthChoice(null);
              }}
            />
          ) : null}
          {month && statements.length > 1 ? (
            <MonthStepper value={month} onChange={setMonthChoice} min={statements[0]!.periodMonth} max={statements.at(-1)!.periodMonth} />
          ) : null}
          {statement ? (
            <StatementDetail
              key={statement.id}
              statement={statement}
              cardName={card.name}
              charges={transactions
                .filter((tx) => tx.cardStatementId === statement.id && tx.personIsSelf && financialFlow(tx).type === "expense")
                .sort((a, b) => (b.purchaseDate ?? b.effectiveDate).localeCompare(a.purchaseDate ?? a.effectiveDate))}
              payments={paymentsState.data
                .filter((payment) => payment.statementId === statement.id)
                .sort((a, b) => a.paidOn.localeCompare(b.paidOn))}
              categoryName={(id) => (id ? categoryNames.get(id) : undefined) ?? tr.common.none}
              notes={new Map(transactionsState.data.map(({ id, note }) => [id, note]))}
            />
          ) : (
            <EmptyState icon={ReceiptText} title={tr.cardStatement.noStatements} hint={tr.cardStatement.noStatementsHint} />
          )}
        </>
      )}
    </Screen>
  );
}
