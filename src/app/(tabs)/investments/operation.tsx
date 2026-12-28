import React, { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Redirect, useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import ArrowDownToLine from "lucide-react-native/icons/arrow-down-to-line";
import ArrowUpFromLine from "lucide-react-native/icons/arrow-up-from-line";
import Landmark from "lucide-react-native/icons/landmark";
import Plus from "lucide-react-native/icons/plus";
import Trash from "lucide-react-native/icons/trash";
import { addInvestmentOperation, deleteInvestmentOperation, updateInvestmentOperation } from "../../../data/repo";
import {
  useAnsweredForId,
  useInvestmentCategoriesState,
  useInvestmentOperationsState,
  useInvestmentProfilesState,
  useInvestmentProductsState,
  useInvestmentWalletSnapshot,
  usePersonsState,
  useUserId,
} from "../../../data/hooks";
import { todayISO } from "../../../domain/calendar";
import { classifyRecordId } from "../../../domain/route-params";
import {
  formatInvestmentQuantityAtoms,
  InvestmentDomainError,
  parseInvestmentQuantity,
  resolveInvestmentQuote,
  type InvestmentOperationKind,
} from "../../../domain/investments";
import { formatMinorCompact, formatMinorInput } from "../../../domain/money";
import { userMessage } from "../../../kit/domain/user-error";
import { dateLabel, tr } from "../../../i18n/tr";
import { scheduleSync } from "../../../sync/engine";
import { DateField } from "../../../kit/ui/date-field";
import { Amount, Body, Button, Card, CardListSkeleton, DataGateScreen, Divider, FadeIn, FieldNote, IconButton, MoneyField, Notice, PanelHeader, Screen, Select, TextField, ToggleRow } from "../../../ui/components";
import { Segmented } from "../../../kit/ui/segmented";
import { INPUT_LIMITS } from "../../../domain/input";
import { navigateBack } from "../../../kit/ui/navigation";
import { useDirtyExitGuard, useDraftDirty } from "../../../kit/ui/dirty-exit";
import { useRotatingPlaceholder } from "../../../kit/ui/placeholders";
import { appType, controlSize, iconSize, iconStroke, radius, spacing, type, useTheme, weight } from "../../../ui/theme";
import { balanceLine, showSaveResult } from "../../../ui/save-result";
import { useOperationGuard } from "../../../ui/operation-guard";
import { awaitProduct } from "../../../ui/product-handoff";
import { appConfirm, appError } from "../../../kit/ui/dialog";
import { showNotice } from "../../../kit/ui/undo";
import { successNotice } from "../../../kit/ui/haptics";

const VALID_KINDS = new Set<InvestmentOperationKind>(["existing", "buy", "sell", "contribution"]);
type ContributionMode = "units" | "amount";

function errorText(error: unknown): string {
  if (!(error instanceof InvestmentDomainError)) return userMessage(error, tr.errors.saveFailed);
  return {
    insufficient_cash: tr.investments.insufficientCash,
    oversold: tr.investments.oversold,
    unknown_quantity: tr.investments.unknownQuantity,
    quote_inconsistent: tr.investments.inconsistentQuote,
    quote_incomplete: tr.investments.incompleteQuote,
    invalid_quantity: tr.investments.invalidQuantity,
    // This code means a non-positive figure, not the ceiling (which throws a plain Error).
    invalid_money: tr.investments.invalidAmount,
    invalid_date: tr.investments.invalidDate,
    unknown_product: tr.investments.noProducts,
    unknown_operation: tr.investments.operationDeleted,
    invalid_operation: tr.investments.invalidOperation,
  }[error.code];
}

function holdingQuantities(
  products: ReturnType<typeof useInvestmentProductsState>["data"],
  operations: ReturnType<typeof useInvestmentOperationsState>["data"],
  editingId?: string,
): Map<string, bigint> {
  const quantities = new Map(products.map((product) => [product.id, 0n]));
  const unknown = new Set<string>();
  for (const operation of operations) {
    if (operation.id === editingId) continue;
    if (operation.quantity == null) {
      if (operation.kind === "contribution") unknown.add(operation.productId);
      continue;
    }
    const atoms = parseInvestmentQuantity(operation.quantity).atoms;
    const sign = operation.kind === "sell" ? -1n : 1n;
    quantities.set(operation.productId, (quantities.get(operation.productId) ?? 0n) + sign * atoms);
  }
  for (const productId of unknown) quantities.delete(productId);
  return quantities;
}

/** Where an operation moves money: one mark wherever it is shown, and `operationImpact` says it in words. */
const IMPACT_ICONS = { existing: Landmark, buy: ArrowDownToLine, contribution: ArrowDownToLine, sell: ArrowUpFromLine } as const;

/**
 * The quantity, unit price and total as typed, and the quote they settle on.
 * `calculated` ignores the typed total, so the total field can suggest what the
 * other two make; `quote` holds all three to agreeing.
 */
function draftQuote(quantity: string, unitMinor: number | null, totalMinor: number | null, amountOnly: boolean) {
  const typed = quantity.trim() !== "";
  let quantityError: string | null = null;
  let atoms: bigint | null = null;
  try {
    atoms = typed ? parseInvestmentQuantity(quantity).atoms : null;
  } catch {
    quantityError = tr.investments.invalidQuantity;
  }
  if (amountOnly || !typed || quantityError || (unitMinor == null && totalMinor == null)) return { atoms, quantityError, calculated: null, quote: null, totalError: null };
  // "1 gram for 4.250" is how a purchase is remembered: the total names the unit price.
  if (unitMinor == null) {
    try {
      return { atoms, quantityError, calculated: null, quote: resolveInvestmentQuote({ quantity, totalMinor }), totalError: null };
    } catch (error) {
      return { atoms, quantityError, calculated: null, quote: null, totalError: errorText(error) };
    }
  }
  const attempt = (withTotal: boolean) => {
    try {
      return { quote: resolveInvestmentQuote({ quantity, unitPriceMinor: unitMinor, ...(withTotal ? { totalMinor } : {}) }), error: null };
    } catch (error) {
      return { quote: null, error: errorText(error) };
    }
  };
  const full = attempt(true);
  return { atoms, quantityError, calculated: attempt(false).quote, quote: full.quote, totalError: totalMinor != null ? full.error : null };
}

/**
 * The product is derived, never stored. `asked` is the product defined on the way here, or else the one the address
 * names. A hand's choice holds while `asked` is the one it was made under, and while one is held the form shows it or
 * nothing, never another in its place. With none held the form shows `asked`, or the only product there is. A product
 * defined on the way is asked for before its row reaches the table: the form waits for it with no product, where
 * settling on the only other one booked the operation wrongly. An edit holds its row's product as a choice from the moment the row fills the form,
 * and `waits` until then. `chosen` is what the leave-guard compares.
 */
function useProduct(products: readonly { id: string }[], asked: string | undefined, waits: boolean) {
  const [pick, setPick] = useState<{ id: string; under: string | undefined } | null>(null);
  const chosen = pick && pick.under === asked ? pick.id : null;
  const named = chosen ?? asked;
  const only = waits || products.length !== 1 ? null : products[0]!.id;
  const productId = named ? (products.some((product) => product.id === named) ? named : null) : only;
  // Choosing the product already named changes nothing to ask about. One shown only because it is the only one is
  // held by a tap, so a second product arriving by sync does not clear what the user confirmed.
  const pickProduct = (id: string) => (id === named ? undefined : setPick({ id, under: asked }));
  return { productId, chosen, pickProduct };
}

function useOperationDraft() {
  const params = useLocalSearchParams<{ kind?: string; productId?: string; id?: string }>();
  const requestedKind: InvestmentOperationKind = VALID_KINDS.has(params.kind as InvestmentOperationKind) ? params.kind as InvestmentOperationKind : "buy";
  const router = useRouter();
  const userId = useUserId();
  const productsState = useInvestmentProductsState();
  const operationsState = useInvestmentOperationsState();
  const profilesState = useInvestmentProfilesState();
  const editing = params.id ? operationsState.data.find((operation) => operation.id === params.id) : undefined;
  const baseKind = editing?.kind ?? requestedKind;
  const holdings = useMemo(
    () => holdingQuantities(productsState.data, operationsState.data, editing?.id),
    [productsState.data, operationsState.data, editing?.id],
  );
  const products = productsState.data.filter((product) =>
    baseKind === "contribution" ? product.assetType === "pension" : baseKind !== "sell" || (holdings.get(product.id) ?? 0n) > 0n,
  );
  const [hydrated, setHydrated] = useState<string | null>(null);
  const [handed, setHanded] = useState<string>();
  useEffect(() => awaitProduct(setHanded), []);
  const { productId, chosen, pickProduct } = useProduct(products, handed ?? params.productId, params.id != null && hydrated !== params.id);
  const [date, setDate] = useState(todayISO());
  const [quantity, setQuantity] = useState("");
  const [unit, setUnit] = useState<{ raw: string; minor: number | null }>({ raw: "", minor: null });
  const [total, setTotal] = useState<{ raw: string; minor: number | null }>({ raw: "", minor: null });
  const [note, setNote] = useState("");
  const [contributionMode, setContributionMode] = useState<ContributionMode>("units");
  const [busy, setBusy] = useState(false);
  const operationGuard = useOperationGuard();
  // `useDraftDirty` reads this only until it captures a baseline, so it is false until the form below is filled from
  // the row: otherwise the baseline is the empty form and the filling reads as the owner's edit.
  const settled = !params.id || hydrated === params.id;
  const { allowExit } = useDirtyExitGuard(
    useDraftDirty(JSON.stringify({ chosen, date, quantity, unit: unit.raw, total: total.raw, note, contributionMode }), settled) && !busy,
  );

  // Filled from the row in the render that first sees it, so no render shows an edit with an empty form.
  const fill = (row: NonNullable<typeof editing>) => {
    setHydrated(row.id);
    pickProduct(row.productId);
    setDate(row.operationDate);
    setQuantity(row.quantity ?? "");
    setUnit({ minor: row.unitPriceMinor, raw: row.unitPriceMinor == null ? "" : formatMinorInput(row.unitPriceMinor) });
    setTotal({ minor: row.totalMinor, raw: formatMinorInput(row.totalMinor) });
    setContributionMode(row.kind === "contribution" && row.quantity == null ? "amount" : "units");
    setNote(row.note ?? "");
  };
  if (editing && hydrated !== editing.id) fill(editing);

  const selected = products.find((product) => product.id === productId);
  // A new purchase of a pension product is a contribution.
  const kind: InvestmentOperationKind = !editing && baseKind === "buy" && selected?.assetType === "pension" ? "contribution" : baseKind;
  const amountOnly = kind === "contribution" && contributionMode === "amount";
  const quoted = useMemo(() => draftQuote(quantity, unit.minor, total.minor, amountOnly), [quantity, unit.minor, total.minor, amountOnly]);
  const heldAtoms = productId ? holdings.get(productId) ?? null : null;
  const oversellError = kind === "sell" && quoted.atoms != null && heldAtoms != null && quoted.atoms > heldAtoms
    ? tr.investments.oversoldWithHolding(formatInvestmentQuantityAtoms(heldAtoms))
    : null;
  // An edit whose row is gone has nothing to change, and must not be saved as a new operation.
  const canSave = productId != null && (!params.id || editing != null) && !busy && !oversellError && !quoted.quantityError && !quoted.totalError && (amountOnly ? total.minor != null : quoted.quote != null);
  /** Only after a refused save: the form does not scold while it is being filled. */
  const [attempted, setAttempted] = useState(false);
  const missing = attempted
    ? {
        product: productId == null ? tr.investments.missingProduct : null,
        quantity: !amountOnly && quantity.trim() === "" ? tr.investments.missingQuantity : null,
        price: !amountOnly && unit.minor == null && total.minor == null ? tr.investments.missingPrice : null,
        total: amountOnly && total.minor == null ? tr.investments.missingTotal : null,
      }
    : { product: null, quantity: null, price: null, total: null };

  // Money moved with the operation itself, so a purchase never stops at an empty wallet.
  const walletCash = useInvestmentWalletSnapshot().data?.cashMinor ?? null;
  const ledgerItems = useInvestmentCategoriesState().data.filter((category) => category.isTransfer && category.deletedAt == null);
  const selfId = usePersonsState().data.find((person) => person.isSelf && person.deletedAt == null)?.id ?? null;
  const [ledgerItemId, setLedgerItemId] = useState<string | null>(null);
  const ledgerItem = ledgerItems.find((category) => category.id === ledgerItemId) ?? ledgerItems[0] ?? null;
  const ledgerItemName = ledgerItem?.name ?? tr.template.categoryNames.investment;
  const operationTotal = amountOnly ? total.minor : quoted.quote?.totalMinor ?? null;
  const spends = !editing && (kind === "buy" || kind === "contribution");
  const shortMinor = spends && operationTotal != null && walletCash != null && operationTotal > walletCash ? operationTotal - walletCash : 0;
  const [fundOn, setFundOn] = useState(false);
  const [fund, setFund] = useState<{ raw: string; minor: number | null }>({ raw: "", minor: null });
  // An empty field means exactly what is missing.
  const fundMinor = fund.minor ?? shortMinor;
  const fundError = fundOn && fundMinor < shortMinor ? tr.investments.fundTooLittle(formatMinorCompact(shortMinor)) : null;
  const [bankOn, setBankOn] = useState(false);
  const banks = !editing && kind === "sell";
  const transfer = selfId == null
    ? undefined
    : spends && fundOn && fundMinor > 0
      ? { amountMinor: fundMinor, categoryId: ledgerItem?.id ?? null, categoryName: ledgerItemName, personId: selfId }
      : banks && bankOn && operationTotal != null
        ? { amountMinor: -operationTotal, categoryId: ledgerItem?.id ?? null, categoryName: ledgerItemName, personId: selfId }
        : undefined;

  const productName = selected?.name ?? tr.saved.fallbackName;
  /** The write itself, and the card that says what it did. */
  const write = async (product: string) => {
    const input = {
      productId: product,
      kind,
      operationDate: date,
      quantity: amountOnly ? null : quoted.quote!.quantity,
      unitPriceMinor: amountOnly ? null : quoted.quote!.unitPriceMinor,
      totalMinor: amountOnly ? total.minor! : quoted.quote!.totalMinor,
      note,
    };
    if (editing) {
      await updateInvestmentOperation(userId, editing.id, input);
      successNotice();
      showNotice(tr.saved.updated(productName));
      return;
    }
    const id = await addInvestmentOperation(userId, input, transfer);
    // Free cash moves by the operation and by any money it brought along or sent back.
    const cashDelta = (transfer?.amountMinor ?? 0) + (kind === "sell" ? input.totalMinor : spends ? -input.totalMinor : 0);
    showSaveResult({
      name: productName,
      amountMinor: input.totalMinor,
      detail: balanceLine(walletCash, cashDelta, tr.saved.freeCash),
      // With a ledger transfer the operation is half of one write; removing it alone would leave the other half.
      undo: transfer ? null : () => deleteInvestmentOperation(userId, id).then(() => scheduleSync(userId)),
    });
  };

  const left = useRef(false);
  const gone = () => {
    // Once: the write that finds the row gone and the read that reports it can both arrive.
    if (left.current) return;
    left.current = true;
    showNotice(tr.investments.operationDeleted);
    allowExit(() => navigateBack(router, "/(tabs)/investments"));
  };
  const leaveGone = useEffectEvent(gone);
  // The row went while its form stood open (an undo, a sync), or the address names none: nothing here can be saved,
  // so the form says so and leaves at once, where it used to turn into a new operation's form with a mute button.
  // Only in front: the way out is a back step, which under another screen would close that one. And only on an answer
  // later than the asking (ARCHITECTURE decision 21), so a row written a moment ago is not read as gone.
  const record = classifyRecordId(params.id);
  const answered = useAnsweredForId(operationsState, record, editing != null);
  const focused = useIsFocused();
  const rowGone = focused && Boolean(params.id) && !editing && (record == null || (answered && operationsState.status === "ready"));
  useEffect(() => {
    if (rowGone) leaveGone();
  }, [rowGone]);
  // `busy` is state, read stale by a second tap in the same frame; the guard closes synchronously.
  const save = () => operationGuard.run(async () => {
    if (!productId || !canSave || fundError) {
      setAttempted(true);
      return;
    }
    if (shortMinor > 0 && !fundOn) {
      const fundNow = await appConfirm(tr.investments.shortTitle, tr.investments.shortDialog(formatMinorCompact(shortMinor)), tr.investments.fundAction);
      if (fundNow) setFundOn(true);
      return;
    }
    setBusy(true);
    try {
      await write(productId);
      scheduleSync(userId);
      allowExit(() => navigateBack(router, "/(tabs)/investments"));
    } catch (error) {
      // Removed between the press and the write, before this screen heard of it: the same answer.
      if (error instanceof InvestmentDomainError && error.code === "unknown_operation") gone();
      else void appError(errorText(error));
    } finally {
      setBusy(false);
    }
  });

  return {
    profilesState, editing, baseKind, kind, products, selected, productId, setProductId: pickProduct, date, setDate, quantity, setQuantity, unit, setUnit, total, setTotal,
    note, setNote, contributionMode, setContributionMode, amountOnly, quoted, heldAtoms, oversellError, canSave, busy, save, missing,
    walletCash, operationTotal, shortMinor, fundOn, setFundOn, fund, setFund, fundError, banks, bankOn, setBankOn,
    ledgerItems, ledgerItem, setLedgerItemId, ledgerItemName,
    title: editing ? tr.investments.editOperation : tr.investments.operationTitle[kind],
    calculationTotal: amountOnly ? total.minor : quoted.quote?.totalMinor ?? quoted.calculated?.totalMinor ?? null,
  };
}

type OperationDraft = ReturnType<typeof useOperationDraft>;

/** One labelled figure in the summary. */
function SummaryTile({ label, minWidth, children }: { label: string; minWidth: number; children: React.ReactNode }) {
  const { palette } = useTheme();
  return (
    <View style={{ flex: 1, minWidth, padding: spacing.sm, borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.border }}>
      <Text style={[type.small, { color: palette.textSecondary }]}>{label}</Text>
      {children}
    </View>
  );
}

function OperationSummary({ draft }: { draft: OperationDraft }) {
  const { palette } = useTheme();
  const { kind, selected, date, title, calculationTotal: totalMinor, unit } = draft;
  const Icon = IMPACT_ICONS[kind];
  const impact = tr.investments.operationImpact[kind];
  return (
    <FadeIn>
      <View
        testID="investment-operation-summary"
        accessible
        accessibilityRole="image"
        accessibilityLabel={`${title}. ${selected?.name ?? tr.investments.product}. ${dateLabel(date)}. ${totalMinor == null ? "—" : formatMinorCompact(totalMinor)}. ${impact}`}
      >
        <Card>
          <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
            <View style={{ width: controlSize.regular, height: controlSize.regular, borderRadius: radius.md, alignItems: "center", justifyContent: "center", backgroundColor: palette.primarySoft }}>
              <Icon accessible={false} size={iconSize.tile} color={palette.accentText} strokeWidth={iconStroke.regular} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={[type.small, { color: palette.textSecondary }]}>{tr.investments.calculationSummary}</Text>
              <Text style={[type.heading, { color: palette.textStrong, marginTop: 2 }]}>{title}</Text>
              <Text style={[type.small, { color: palette.textSecondary, marginTop: 2 }]}>
                {selected ? `${selected.name} · ${tr.investments.types[selected.assetType]}` : tr.investments.product}
              </Text>
            </View>
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginTop: spacing.lg }}>
            <SummaryTile label={tr.investments.operationDate} minWidth={110}>
              <Text style={[type.label, { color: palette.textStrong, marginTop: 2 }]}>{dateLabel(date)}</Text>
            </SummaryTile>
            <SummaryTile label={tr.investments.operationImpactLabel} minWidth={110}>
              <Text style={[type.label, { color: palette.textStrong, marginTop: 2 }]}>{impact}</Text>
            </SummaryTile>
          </View>
          {!draft.amountOnly ? (
            <View style={{ flexDirection: "row", gap: spacing.sm, marginTop: spacing.sm }}>
              <SummaryTile label={tr.investments.quantity} minWidth={0}>
                <Text style={[appType.amountSm, { color: palette.textStrong, marginTop: 2 }]}>{draft.quantity || "—"}</Text>
              </SummaryTile>
              <SummaryTile label={tr.investments.unitPrice} minWidth={0}>
                {unit.minor == null
                  ? <Text style={[appType.amountSm, { color: palette.textStrong, marginTop: 2 }]}>—</Text>
                  : <Amount minor={unit.minor} colorized={false} accessibilityLabel={formatMinorCompact(unit.minor)} style={[appType.amountSm, { color: palette.textStrong, marginTop: 2, textAlign: "left" }]} />}
              </SummaryTile>
            </View>
          ) : null}
          <View style={{ marginVertical: spacing.sm }}>
            <Divider />
          </View>
          <View style={{ flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", gap: spacing.md }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={[type.small, { color: palette.textSecondary }]}>{tr.investments.calculatedTotal}</Text>
              <Text style={[type.small, { color: palette.textSecondary, marginTop: 2 }]}>{tr.investments.operationHint[kind]}</Text>
            </View>
            {totalMinor == null
              ? <Text style={[appType.amountCell, { color: palette.textSecondary, textAlign: "right" }]}>—</Text>
              : <Amount minor={totalMinor} colorized={false} color={palette.textStrong} accessibilityLabel={formatMinorCompact(totalMinor)} style={{ textAlign: "right" }} />}
          </View>
        </Card>
      </View>
    </FadeIn>
  );
}

/** Beside the quantity of a sale, how much of the product is held. */
function HeldQuantity({ atoms }: { atoms: bigint }) {
  const { palette } = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={tr.investments.availableQuantityShort(formatInvestmentQuantityAtoms(atoms))}
      style={{
        width: "34%",
        maxWidth: 148,
        minWidth: 96,
        minHeight: controlSize.regular,
        justifyContent: "center",
        paddingHorizontal: spacing.sm,
        paddingVertical: spacing.xs,
        borderRadius: radius.sm,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: palette.border,
        backgroundColor: palette.primarySoft,
      }}
    >
      <Text style={[type.small, { color: palette.textSecondary }]}>{tr.investments.availableQuantity}</Text>
      <Text style={[appType.amountSm, { color: palette.textStrong, fontWeight: weight.semibold, marginTop: 1 }]}>{formatInvestmentQuantityAtoms(atoms)}</Text>
    </View>
  );
}

function QuoteFields({ draft }: { draft: OperationDraft }) {
  const { quantity, unit, total, quoted } = draft;
  const unitPlaceholder = useRotatingPlaceholder(tr.placeholders.investmentUnitPrice, unit.raw.length === 0 || total.raw.length === 0);
  const onTotal = (raw: string, minor: number | null) => draft.setTotal({ raw, minor });
  if (draft.amountOnly) return <MoneyField label={tr.investments.requiredTotal} value={total.raw} placeholder={unitPlaceholder} onChangeMinor={onTotal} error={draft.missing.total} />;
  return (
    <>
      <View style={{ flexDirection: "row", alignItems: "stretch", gap: spacing.sm, marginBottom: spacing.md }}>
        <TextField
          testID="investment-quantity"
          label={tr.investments.requiredQuantity}
          value={quantity}
          error={quoted.quantityError ?? draft.oversellError ?? draft.missing.quantity}
          onChangeText={(raw) => draft.setQuantity(raw.replace(/[^\d.,]/g, "").slice(0, 30))}
          keyboardType="decimal-pad"
          inputMode="decimal"
          maxLength={INPUT_LIMITS.text}
          examples={tr.placeholders.investmentQuantity}
          style={{ flex: 1, minWidth: 0 }}
        />
        {draft.kind === "sell" && draft.selected && draft.heldAtoms != null ? <HeldQuantity atoms={draft.heldAtoms} /> : null}
      </View>
      <MoneyField
        testID="investment-unit-price"
        label={tr.investments.requiredUnitPrice}
        value={unit.raw}
        placeholder={unit.minor == null && quoted.quote ? formatMinorInput(quoted.quote.unitPriceMinor) : unitPlaceholder}
        onChangeMinor={(raw, minor) => draft.setUnit({ raw, minor })}
        error={draft.missing.price}
      />
      <FieldNote note={tr.investments.quoteHint}>
        <MoneyField
          label={tr.investments.optionalTotal}
          value={total.raw}
          error={quoted.totalError}
          placeholder={quoted.calculated ? formatMinorInput(quoted.calculated.totalMinor) : tr.common.optionalHint}
          onChangeMinor={onTotal}
        />
      </FieldNote>
    </>
  );
}

/**
 * The ledger side of the operation: money added for a purchase the wallet
 * cannot pay, or a sale's proceeds taken straight back. Shown only where it
 * applies, so an ordinary purchase from free cash reads as before.
 */
function LedgerTransfer({ draft }: { draft: OperationDraft }) {
  const funding = draft.shortMinor > 0 || draft.fundOn;
  if (!funding && !draft.banks) return null;
  const itemPicker = draft.ledgerItems.length > 1 ? (
    <Select
      label={tr.investments.ledgerItem}
      options={draft.ledgerItems.map((category) => ({ value: category.id, label: category.name }))}
      value={draft.ledgerItem?.id ?? null}
      onChange={draft.setLedgerItemId}
    />
  ) : null;
  if (!funding) {
    return (
      <View style={{ marginBottom: spacing.md }}>
        <ToggleRow title={tr.investments.bankSaleToggle} value={draft.bankOn} onValueChange={draft.setBankOn} />
        {draft.bankOn ? (
          <View style={{ marginTop: spacing.sm }}>
            {itemPicker}
            <Body muted>{tr.investments.bankSaleExplain(draft.ledgerItemName)}</Body>
          </View>
        ) : null}
      </View>
    );
  }
  return (
    <View testID="investment-funding" style={{ marginBottom: spacing.md }}>
      {draft.shortMinor > 0 && draft.walletCash != null && draft.operationTotal != null ? (
        <Notice
          tone="warning"
          text={tr.investments.shortBody(formatMinorCompact(draft.walletCash), formatMinorCompact(draft.operationTotal), formatMinorCompact(draft.shortMinor))}
        />
      ) : null}
      <ToggleRow title={tr.investments.fundToggle} value={draft.fundOn} onValueChange={draft.setFundOn} />
      {draft.fundOn ? (
        <View style={{ marginTop: spacing.sm }}>
          <MoneyField
            testID="investment-funding-amount"
            label={tr.investments.fundAmount}
            value={draft.fund.raw}
            placeholder={formatMinorInput(draft.shortMinor)}
            onChangeMinor={(raw, minor) => draft.setFund({ raw, minor })}
            error={draft.fundError}
          />
          {itemPicker}
          <Body muted>{tr.investments.fundExplain(draft.ledgerItemName)}</Body>
        </View>
      ) : null}
    </View>
  );
}

function OperationFields({ draft }: { draft: OperationDraft }) {
  const router = useRouter();
  // The address's id and not the row's: the button is live before the row is read.
  const { id } = useLocalSearchParams<{ id?: string }>();
  const { baseKind, products } = draft;
  const addProduct = () => router.push({ pathname: "/investments/product", params: { next: baseKind, ...(id ? { id } : {}) } });
  return (
    <Card>
      <PanelHeader icon={IMPACT_ICONS[draft.kind]} title={draft.title} />
      <Select
        label={tr.investments.product}
        options={products.map((product) => ({ value: product.id, label: `${product.name} · ${tr.investments.types[product.assetType]}` }))}
        value={draft.productId}
        onChange={draft.setProductId}
        placeholder={tr.investments.product}
        onCreate={baseKind === "sell" ? undefined : { label: tr.investments.addProduct, run: addProduct }}
        error={draft.missing.product}
      />
      {products.length === 0 && baseKind !== "sell" ? (
        <View style={{ marginBottom: spacing.md }}>
          <Button icon={Plus} label={tr.investments.addProduct} onPress={addProduct} />
        </View>
      ) : null}
      <View style={{ marginBottom: spacing.md }}>
        <DateField label={tr.investments.operationDate} value={draft.date} onChange={draft.setDate} max={todayISO()} />
      </View>
      {draft.kind === "contribution" ? (
        <View style={{ marginBottom: spacing.md }}>
          <Segmented
            label={tr.investments.quantity}
            chosen={draft.contributionMode}
            onChoose={draft.setContributionMode}
            options={[{ id: "units", name: tr.investments.contributionWithUnits }, { id: "amount", name: tr.investments.contributionAmountOnly }]}
          />
        </View>
      ) : null}
      <QuoteFields draft={draft} />
      <LedgerTransfer draft={draft} />
      <TextField label={tr.common.note} value={draft.note} onChangeText={draft.setNote} maxLength={INPUT_LIMITS.note} multiline examples={tr.placeholders.investmentNote} />
    </Card>
  );
}

export default function InvestmentOperationScreen() {
  const router = useRouter();
  const { palette } = useTheme();
  const draft = useOperationDraft();
  const { profilesState, editing } = draft;
  if (profilesState.updatedAt == null) {
    return <DataGateScreen title={draft.title} back="/(tabs)/investments" status={profilesState.status} retry={profilesState.retry} skeleton={<CardListSkeleton />} />;
  }
  if (profilesState.data.length === 0) return <Redirect href="/investments/setup" />;
  return (
    <Screen title={draft.title} back="/(tabs)/investments">
      <OperationSummary draft={draft} />
      <OperationFields draft={draft} />
      <Button
        testID="investment-operation-save"
        label={draft.title}
        // With nothing to record on yet, defining the product is the one filled button.
        variant={draft.products.length === 0 && draft.baseKind !== "sell" ? "secondary" : "primary"}
        loading={draft.busy}
        onPress={() => void draft.save()}
      />
      {editing ? (
        <View
          testID="investment-history-removal-row"
          style={{
            width: "100%",
            alignSelf: "stretch",
            marginTop: spacing.xl,
            paddingTop: spacing.md,
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: palette.border,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: spacing.md,
          }}
        >
          <Text style={[type.small, { color: palette.textSecondary, flex: 1, minWidth: 0, flexShrink: 1 }]}>{tr.investments.removeProductHistoryHint}</Text>
          <IconButton
            icon={Trash}
            tone="danger"
            label={tr.investments.removeProductHistory}
            onPress={() => router.push({ pathname: "/investments/correction", params: { productId: editing.productId } })}
          />
        </View>
      ) : null}
    </Screen>
  );
}
