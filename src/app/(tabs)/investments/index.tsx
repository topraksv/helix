import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import type { LucideIcon } from "lucide-react-native";
import { useRouter } from "expo-router";
import ArrowDownToLine from "lucide-react-native/icons/arrow-down-to-line";
import ArrowUpFromLine from "lucide-react-native/icons/arrow-up-from-line";
import Landmark from "lucide-react-native/icons/landmark";
import PackagePlus from "lucide-react-native/icons/package-plus";
import Pencil from "lucide-react-native/icons/pencil";
import Plus from "lucide-react-native/icons/plus";
import Sparkles from "lucide-react-native/icons/sparkles";
import Trash from "lucide-react-native/icons/trash";
import WalletCards from "lucide-react-native/icons/wallet-cards";
import {
  deleteInvestmentOperation,
  restoreInvestmentOperation,
} from "../../../data/repo";
import { useInvestmentWalletSnapshot, useInvestmentWorkspaceState, useUserId } from "../../../data/hooks";
import { INVESTMENT_ASSET_TYPES, type InvestmentAssetType } from "../../../domain/investments";
import { formatMinorCompact } from "../../../domain/money";
import { todayISO } from "../../../domain/calendar";
import { dateLabel, tr } from "../../../i18n/tr";
import { Amount, Button, Card, CardList, DataStateNotice, Divider, EmptyState, Heading, IconButton, ListRow, MetricStrip, PanelHeader, Row, Screen, SectionHeader } from "../../../ui/components";
import { Donut, useSeriesColors, walletDonutSlices } from "../../../ui/charts";
import { interactionSurface } from "../../../kit/ui/interaction";
import { Press } from "../../../kit/ui/press";
import { usePullSync } from "../../../kit/ui/pull-sync";
import { Chips, TileGrid } from "../../../kit/ui/tiles";
import { appType, borderWidth, density, iconSize, iconStroke, optionTile, spacing, type, useTheme, weight } from "../../../ui/theme";
import { useContentWidth, useMeasuredWidth } from "../../../ui/viewport";
import { ASSET_TYPE_ICONS } from "../../../ui/category-icon";
import { WorkspaceGrid } from "../../../ui/workspace-layout";
import { scheduleSync } from "../../../sync/engine";
import { userMessage } from "../../../kit/domain/user-error";
import { shouldUseCompactInvestmentHero, shouldUseDesktopInvestmentHero } from "../../../ui/responsive";
import { appError } from "../../../kit/ui/dialog";
import { showUndo } from "../../../kit/ui/undo";
import { successNotice } from "../../../kit/ui/haptics";

// Every peer section inside the wallet uses one 16pt boundary; internal label/value gaps stay smaller.
const INVESTMENT_SECTION_GAP = spacing.lg;

function InvestmentQuickAction({
  icon: Icon,
  label,
  caption,
  compact,
  disabledReason,
  onPress,
}: {
  icon: LucideIcon;
  label: string;
  /** What the action does to the money, in three words. */
  caption: string;
  compact: boolean;
  /** Dimmed, yet a tap says why: a dead tile teaches nothing. */
  disabledReason?: string | null;
  onPress: () => void;
}) {
  const { palette } = useTheme();
  const disabled = disabledReason != null;
  // A phone's tile wraps some of these and not others: both take two lines there, so a row's captions start level.
  const slot = { width: "100%", minHeight: compact ? type.small.lineHeight * 2 : undefined } as const;
  return (
    <Press
      accessibilityRole="button"
      accessibilityLabel={`${label}. ${caption}`}
      accessibilityState={{ disabled }}
      accessibilityHint={disabledReason ?? undefined}
      onPress={disabledReason ? () => void appError(disabledReason) : onPress}
      style={(state) => ({
        flex: 1,
        flexBasis: 0,
        minWidth: 0,
        alignItems: "center",
        padding: spacing.md,
        gap: spacing.xs,
        borderRadius: optionTile.radius,
        borderCurve: "continuous",
        borderWidth: borderWidth.outline,
        borderColor: disabled ? palette.border : palette.controlBorder,
        ...interactionSurface(palette, state, { base: disabled ? undefined : palette.surfaceAlt, enabled: !disabled }),
      })}
    >
      <View testID="investment-action-icon" accessible={false}>
        <Icon accessible={false} size={iconSize.tile} color={disabled ? palette.textSecondary : palette.accentText} strokeWidth={iconStroke.quiet} />
      </View>
      <View testID="investment-action-label" style={slot}>
        <Text style={[type.small, { color: disabled ? palette.textSecondary : palette.text, fontWeight: weight.semibold, textAlign: "center" }]}>{label}</Text>
      </View>
      <View testID="investment-action-caption" style={slot}>
        <Text style={[type.small, { color: palette.textSecondary, textAlign: "center" }]}>{caption}</Text>
      </View>
    </Press>
  );
}

/**
 * The marks are wallet-relative (into/out of this wallet). A transfer is neither income nor expense, so neither
 * takes positive ink: money into the wallet leaves the spendable balance. On a phone they are the rows of a card
 * of their own, which draws the line between them.
 */
function TransferSummary({ compact, inMinor, outMinor }: { compact: boolean; inMinor: number; outMinor: number }) {
  return (
    <View testID="investment-transfer-summary" style={compact ? undefined : { marginTop: INVESTMENT_SECTION_GAP }}>
      <TransferRow icon={ArrowDownToLine} label={tr.investments.transferredIn} minor={inMinor} />
      {compact ? null : <Divider flush />}
      <TransferRow icon={ArrowUpFromLine} label={tr.investments.transferredOut} minor={outMinor} />
    </View>
  );
}

function TransferRow({ icon, label, minor }: { icon: LucideIcon; label: string; minor: number }) {
  const { palette } = useTheme();
  return (
    <ListRow
      icon={icon}
      iconColor={palette.textSecondary}
      title={label}
      value={(
        <Amount
          minor={minor}
          colorized={false}
          color={minor === 0 ? palette.textSecondary : palette.text}
          accessibilityLabel={`${label}: ${formatMinorCompact(minor)}`}
          style={appType.amountCell}
        />
      )}
    />
  );
}

export default function InvestmentsScreen() {
  const router = useRouter();
  const pull = usePullSync();
  const userId = useUserId();
  // Measured from the card, not the page column, so the layout is right at every zoom.
  const [heroWidth, onHeroLayout] = useMeasuredWidth(0);
  const contentColumn = useContentWidth();
  const heroBox = heroWidth > 0 ? heroWidth - density.list.cardPadding * 2 : contentColumn;
  const compact = shouldUseCompactInvestmentHero(heroBox);
  const desktop = shouldUseDesktopInvestmentHero(heroBox);
  const [productFilter, setProductFilter] = useState<"all" | InvestmentAssetType>("all");
  const { palette } = useTheme();
  const colors = useSeriesColors();
  const { profilesState, productsState, operationsState, transactionsState, categoriesState, personsState, status, ready, retry } = useInvestmentWorkspaceState();
  const profile = profilesState.data[0];
  const selfPersonIds = useMemo(
    () => new Set(personsState.data.filter((person) => person.isSelf).map((person) => person.id)),
    [personsState.data],
  );
  // Hoisted above the early returns to keep hook order unconditional.
  const today = todayISO();
  const transferCategoryIds = useMemo(
    () => new Set(categoriesState.data.filter((category) => category.isTransfer).map((category) => category.id)),
    [categoriesState.data],
  );
  const startedOn = profile?.startedOn;
  const walletTransfers = useMemo(
    () => transactionsState.data.filter((transaction) =>
      transaction.type === "transfer"
      && transaction.status === "realized"
      && transaction.deletedAt == null
      && selfPersonIds.has(transaction.personId)
      && startedOn != null
      && transaction.effectiveDate >= startedOn
      && transaction.effectiveDate <= today
      && transaction.categoryId != null
      && transferCategoryIds.has(transaction.categoryId),
    ),
    [transactionsState.data, selfPersonIds, transferCategoryIds, startedOn, today],
  );
  const transferredInMinor = useMemo(
    () => walletTransfers.reduce((sum, transaction) => sum + Math.max(0, transaction.amountTryMinor), 0),
    [walletTransfers],
  );
  const transferredOutMinor = useMemo(
    () => walletTransfers.reduce((sum, transaction) => sum + Math.max(0, -transaction.amountTryMinor), 0),
    [walletTransfers],
  );
  const wallet = useInvestmentWalletSnapshot();
  const state = wallet.data;
  const productById = new Map(productsState.data.map((product) => [product.id, product]));
  const deleteOperation = async (id: string) => {
    try {
      const snapshot = await deleteInvestmentOperation(userId, id);
      if (!snapshot) return;
      scheduleSync(userId);
      successNotice();
      showUndo(tr.investments.operationDeleted, async () => {
        await restoreInvestmentOperation(userId, snapshot);
        scheduleSync(userId);
      }, "success", { text: tr.investments.deleteOperationBody });
    } catch (error) {
      void appError(userMessage(error, tr.investments.insufficientCash));
    }
  };
  if (ready && !profile) {
    return (
      <Screen title={tr.investments.title} width="workspace">
        <Card>
          <EmptyState
            icon={Landmark}
            title={tr.investments.setupTitle}
            hint={tr.investments.setupBody}
            action={<Button icon={Sparkles} label={tr.investments.setupAction} onPress={() => router.push("/investments/setup")} />}
          />
        </Card>
      </Screen>
    );
  }

  if (!state) {
    return (
      <Screen title={tr.investments.title} width="workspace">
        {/* A replay refusal (oversold, wallet overdrawn) gets its own message; DataStateNotice covers only read failures. */}
        {status === "ready" ? (
          <EmptyState
            icon={Landmark}
            title={tr.investments.title}
            hint={userMessage(wallet.error, tr.investments.insufficientCash)}
          />
        ) : (
          <DataStateNotice status={status} retry={retry} />
        )}
      </Screen>
    );
  }

  const active = state.products.filter((product) => product.active);
  const activeAssetTypes = INVESTMENT_ASSET_TYPES.filter((assetType) => active.some((product) => product.assetType === assetType));
  const visibleActive = productFilter === "all"
    ? active
    : active.filter((product) => product.assetType === productFilter);
  const byType = new Map<InvestmentAssetType, number>();
  for (const product of active) byType.set(product.assetType, (byType.get(product.assetType) ?? 0) + product.costMinor);
  const slices = walletDonutSlices({
    cashLabel: tr.investments.cash,
    cashMinor: state.cashMinor,
    // The full canonical list, empties included: the position in it is what
    // fixes each type's colour, so filtering here would recolour every type
    // below the one that just went to zero.
    assets: INVESTMENT_ASSET_TYPES.map((assetType) => ({
      label: tr.investments.types[assetType],
      valueMinor: byType.get(assetType) ?? 0,
    })),
    colors,
  });
  const totalCapital = state.cashMinor + state.investedCostMinor;
  const cashSummary = (
    <View style={compact ? { width: "100%" } : { flex: 1, minWidth: 0 }}>
      <PanelHeader icon={WalletCards} title={tr.investments.cash} description={tr.investments.readyToInvest} />
      {compact ? (
        <Amount
          minor={state.cashMinor}
          large
          count
          colorized={false}
          testID="investment-cash-amount"
          accessibilityLabel={`${tr.investments.cash}: ${formatMinorCompact(state.cashMinor)}`}
          style={{ color: palette.textStrong, textAlign: "left" }}
        />
      ) : (
        <View testID="investment-cash-amount">
          <Amount
            minor={state.cashMinor}
            large
            count
            colorized={false}
            accessibilityLabel={`${tr.investments.cash}: ${formatMinorCompact(state.cashMinor)}`}
            style={{ textAlign: "left" }}
          />
        </View>
      )}
      {/* The shared compact formatter is the money display policy; a "₺1 Mn" total beside exact parts is that policy, not this line. */}
      <Text style={[type.body, { color: palette.textSecondary, marginTop: spacing.xs }]}>
        {tr.investments.portfolioTotal}: {formatMinorCompact(totalCapital)}
      </Text>
    </View>
  );
  const distributionChart = (
    <Donut
      slices={slices}
      totalMinor={totalCapital}
      // The ring takes a share of the box it is in, so it grows and shrinks
      // with the card instead of stepping between three fixed sizes.
      size={Math.round(Math.min(232, Math.max(112, heroBox * (desktop ? 0.24 : 0.2))))}
    />
  );
  const transferSummary = <TransferSummary compact={compact} inMinor={transferredInMinor} outMinor={transferredOutMinor} />;
  const portfolioMetrics = (
    <MetricStrip
      testID="investment-portfolio-metrics"
      style={{ marginTop: INVESTMENT_SECTION_GAP }}
      items={[
        { label: tr.investments.investedCost, minor: state.investedCostMinor, color: palette.text },
        { label: tr.investments.activeProducts, node: <Text style={[appType.amountCell, { color: palette.text }]}>{active.length}</Text> },
        { label: tr.investments.realizedResult, minor: state.realizedProfitLossMinor, color: state.realizedProfitLossMinor >= 0 ? palette.positiveText : palette.negativeText },
      ]}
    />
  );

  return (
    <Screen
      title={tr.investments.title}
      width="workspace"
      actions={<Button icon={Plus} size="sm" label={tr.investments.addOperation} onPress={() => router.push({ pathname: "/investments/operation", params: { kind: "buy" } })} />}
      onRefresh={pull}
    >
      <DataStateNotice status={wallet.error ? "stale" : status} retry={retry} />
      <View testID="investment-wallet-summary" onLayout={onHeroLayout}>
        {compact ? (
          <>
            <Card>
              {cashSummary}
              {portfolioMetrics}
            </Card>
            <Card>
              {/* The same ring at every width, so the phone can select a holding too. */}
              <View testID="investment-distribution-chart">
                <Heading style={{ marginTop: 0 }}>{tr.investments.distribution}</Heading>
                <Donut slices={slices} totalMinor={totalCapital} size={168} />
              </View>
            </Card>
            <Card rows>{transferSummary}</Card>
          </>
        ) : (
          <Card>
            {desktop ? (
              <View style={{ flexDirection: "row", alignItems: "stretch", gap: spacing.xl }}>
                <View style={{ flex: 0.82, minWidth: 0 }}>
                  {cashSummary}
                  {transferSummary}
                  {portfolioMetrics}
                </View>
                <View testID="investment-distribution-chart" style={{ flex: 1.18, minWidth: 0, justifyContent: "center" }}>
                  {distributionChart}
                </View>
              </View>
            ) : (
              // The desktop arrangement at a smaller scale, so the ring sits at the same height at every breakpoint.
              <View style={{ flexDirection: "row", alignItems: "stretch", gap: spacing.lg }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  {cashSummary}
                  {transferSummary}
                  {portfolioMetrics}
                </View>
                <View testID="investment-distribution-chart" style={{ flex: 1, minWidth: 0, justifyContent: "center" }}>
                  {distributionChart}
                </View>
              </View>
            )}
          </Card>
        )}
      </View>

      <View testID="investment-actions">
        <TileGrid wanted={desktop ? 4 : 2}>
          {[
            <InvestmentQuickAction compact={compact} key="product" icon={PackagePlus} label={tr.investments.addProduct} caption={tr.investments.addProductCaption} onPress={() => router.push("/investments/product")} />,
            <InvestmentQuickAction compact={compact} key="existing" icon={ArrowDownToLine} label={tr.investments.addExisting} caption={tr.investments.addExistingCaption} onPress={() => router.push({ pathname: "/investments/operation", params: { kind: "existing" } })} />,
            // The reason waits for the data: a tile read while the lists are still loading would say there is nothing to sell.
            <InvestmentQuickAction compact={compact} key="sell" icon={ArrowUpFromLine} label={tr.investments.sell} caption={tr.investments.sellCaption} disabledReason={ready && active.length === 0 ? tr.investments.noProductToSell : null} onPress={() => router.push({ pathname: "/investments/operation", params: { kind: "sell" } })} />,
            <InvestmentQuickAction compact={compact} key="refund" icon={WalletCards} label={tr.investments.refundShort} caption={tr.investments.refundCaption} disabledReason={ready && state.cashMinor <= 0 ? tr.investments.noCashToMove : null} onPress={() => router.push({ pathname: "/transaction", params: { intent: "investment-refund" } })} />,
          ]}
        </TileGrid>
      </View>

      <SectionHeader>{tr.investments.activeProducts}</SectionHeader>
      {active.length > 0 ? (
        <View testID="investment-product-filter">
          <Chips
            label={tr.investments.productFilter}
            options={[
              { id: "all" as const, name: tr.common.all },
              ...activeAssetTypes.map((assetType) => ({ id: assetType, name: tr.investments.types[assetType] })),
            ]}
            chosen={productFilter}
            onChoose={setProductFilter}
          />
        </View>
      ) : null}
      {visibleActive.length === 0 ? (
        <Card>
          <EmptyState
            icon={Landmark}
            title={active.length === 0 ? tr.investments.noProducts : tr.investments.noFilteredProducts}
            hint={active.length === 0 ? tr.investments.noProductsHint : tr.investments.noFilteredProductsHint}
          />
        </Card>
      ) : (
        <WorkspaceGrid testID="investment-products" layout="stack">
          {visibleActive.map((product) => {
            const result = product.realizedProfitLossMinor;
            return (
              <Card key={product.id}>
                <ListRow
                  icon={ASSET_TYPE_ICONS[product.assetType]}
                  title={product.name}
                  subtitle={tr.investments.types[product.assetType]}
                  value={(
                    <Text style={[type.small, { color: palette.textSecondary, fontWeight: weight.semibold }]}>
                      {product.quantity != null ? tr.investments.quantityHeld(product.quantity) : tr.investments.quantityUnknown}
                    </Text>
                  )}
                />
                <MetricStrip
                  style={{ marginTop: spacing.sm }}
                  items={[
                    product.averageCostMinor == null
                      ? { label: tr.investments.averageCost, node: <Text style={[appType.amountCell, { color: palette.text }]}>—</Text> }
                      : { label: tr.investments.averageCost, minor: product.averageCostMinor },
                    { label: tr.investments.totalCost, minor: product.costMinor },
                    // ₺0,00, not "—": the wallet states the same quantity as ₺0,00, and a dash would mean "not recorded".
                    {
                      label: result === 0 ? tr.investments.realizedResult : result > 0 ? tr.investments.realizedProfit : tr.investments.realizedLoss,
                      minor: result,
                      color: result === 0 ? palette.textSecondary : result > 0 ? palette.positiveText : palette.negativeText,
                    },
                  ]}
                />
              </Card>
            );
          })}
        </WorkspaceGrid>
      )}

      {operationsState.data.length > 0 ? (
        <>
          <SectionHeader>{tr.investments.history}</SectionHeader>
          <CardList
            items={[...operationsState.data].reverse()}
            keyExtractor={(operation) => operation.id}
            renderItem={(operation) => {
              const productName = productById.get(operation.productId)?.name ?? tr.investments.product;
              const detail = `${tr.investments.operationTitle[operation.kind]} · ${dateLabel(operation.operationDate)}`;
              // Every row draws the same two icons, so the name is what tells a listener which record they act on —
              // everything the row shows, amount included, or two buys on one day read alike.
              const subject = `${productName} · ${detail} · ${formatMinorCompact(operation.totalMinor)}`;
              const amount = (
                <Amount
                  minor={operation.totalMinor}
                  colorized={false}
                  color={palette.text}
                  accessibilityLabel={formatMinorCompact(operation.totalMinor)}
                  style={[appType.amountSm, { textAlign: compact ? "left" : "right" }]}
                />
              );
              return (
                <ListRow
                  title={productName}
                  subtitle={detail}
                  footer={compact ? amount : undefined}
                  value={compact ? undefined : amount}
                  right={(
                    <Row gap={spacing.xs}>
                      <IconButton label={`${tr.common.edit} · ${subject}`} icon={Pencil} onPress={() => router.push({ pathname: "/investments/operation", params: { id: operation.id, kind: operation.kind } })} />
                      <IconButton label={`${tr.investments.deleteOperation} · ${subject}`} icon={Trash} tone="danger" onPress={() => void deleteOperation(operation.id)} />
                    </Row>
                  )}
                />
              );
            }}
          />
        </>
      ) : null}
    </Screen>
  );
}
