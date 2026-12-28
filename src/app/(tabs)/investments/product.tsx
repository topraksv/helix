import { useState } from "react";
import { Text, View } from "react-native";
import PackagePlus from "lucide-react-native/icons/package-plus";
import Shapes from "lucide-react-native/icons/shapes";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { saveInvestmentProduct } from "../../../data/repo";
import { useInvestmentProfilesState, useUserId } from "../../../data/hooks";
import { INVESTMENT_MARKET_TITLES } from "../../../domain/investment-catalog";
import { INPUT_LIMITS } from "../../../domain/input";
import { INVESTMENT_ASSET_TYPES, type InvestmentAssetType, type InvestmentOperationKind } from "../../../domain/investments";
import { ASSET_TYPE_ICONS } from "../../../ui/category-icon";
import { userMessage } from "../../../kit/domain/user-error";
import { tr } from "../../../i18n/tr";
import { scheduleSync } from "../../../sync/engine";
import { Body, Button, Card, CardListSkeleton, ChoiceTile, DataGateScreen, PanelHeader, Row, Screen, Select, TextField } from "../../../ui/components";
import { navigateBack } from "../../../kit/ui/navigation";
import { handProduct } from "../../../ui/product-handoff";
import { useDirtyExitGuard, useDraftDirty } from "../../../kit/ui/dirty-exit";
import { radioGroupKeys } from "../../../kit/ui/keys";
import { TileGrid } from "../../../kit/ui/tiles";
import { appType, iconSize, type Palette, radius, spacing, type, useTheme, weight } from "../../../ui/theme";
import { appError } from "../../../kit/ui/dialog";

function metalMark(
  mark: string,
  tone: "gold" | "silver" | "copper",
  palette: Palette,
) {
  const colors = tone === "gold"
    ? { backgroundColor: palette.tertiarySoft, color: palette.tertiaryText }
    : tone === "silver"
      ? { backgroundColor: palette.surfaceStrong, color: palette.textStrong }
      : { backgroundColor: palette.warning + "24", color: palette.warningText };
  return (
    <View
      style={{
        width: 22,
        height: 22,
        borderRadius: radius.full,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: colors.backgroundColor,
      }}
    >
      <Text style={[type.caption, { color: colors.color, fontWeight: weight.bold, lineHeight: appType.micro.fontSize * 1.2 }]}>{mark}</Text>
    </View>
  );
}

export default function InvestmentProductScreen() {
  const router = useRouter();
  const { next, id: edited } = useLocalSearchParams<{ next?: string; id?: string }>();
  const nextOperation: InvestmentOperationKind | null =
    next === "existing" || next === "buy" || next === "sell" || next === "contribution"
      ? next
      : null;
  const userId = useUserId();
  const profilesState = useInvestmentProfilesState();
  const { palette } = useTheme();
  const [assetType, setAssetType] = useState<InvestmentAssetType>(
    nextOperation === "contribution" ? "pension" : "metal",
  );
  const [marketCode, setMarketCode] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempted, setAttempted] = useState(false);
  // Before the `Redirect` below, because a hook after a conditional return is
  // not a hook this component always runs.
  const { allowExit } = useDirtyExitGuard(useDraftDirty(JSON.stringify({ assetType, marketCode, name, note }), true) && !busy);
  const catalog = INVESTMENT_MARKET_TITLES.filter((item) => item.assetType === assetType);
  const catalogMode = assetType === "metal" || assetType === "currency";
  const selectedCatalog = catalog.find((item) => item.code === marketCode);
  const customCode = assetType === "metal" ? "OTHER_METAL" : "OTHER_CURRENCY";
  const customCatalog = catalogMode && marketCode === customCode;
  const ProductIcon = ASSET_TYPE_ICONS[assetType];
  const effectiveName = catalogMode
    ? customCatalog ? name.trim() : selectedCatalog?.label ?? ""
    : name.trim();

  if (profilesState.updatedAt == null) {
    return <DataGateScreen title={tr.investments.addProduct} back="/(tabs)/investments" status={profilesState.status} retry={profilesState.retry} skeleton={<CardListSkeleton />} />;
  }
  if (profilesState.data.length === 0) return <Redirect href="/investments/setup" />;

  // The button stays live: a refused press marks the picker or the name.
  const save = async () => {
    if (busy) return;
    if (!effectiveName) return setAttempted(true);
    setBusy(true);
    try {
      const id = await saveInvestmentProduct(userId, {
        assetType,
        name: effectiveName,
        marketCode: catalogMode && !customCatalog ? marketCode : null,
        note,
      });
      scheduleSync(userId);
      allowExit(() => {
        if (nextOperation && handProduct(id)) {
          // Back to the form that asked, with what it holds: a form put over the asking one left that one underneath
          // to come back to and save again.
          router.back();
        } else if (nextOperation) {
          router.dismissTo({ pathname: "/investments/operation", params: { kind: nextOperation, productId: id, ...(edited ? { id: edited } : {}) } });
        } else {
          navigateBack(router, "/(tabs)/investments");
        }
      });
    } catch (error) {
      void appError(userMessage(error, tr.errors.saveFailed));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen title={tr.investments.addProduct} back="/(tabs)/investments">
      <Card>
        <PanelHeader icon={Shapes} title={tr.investments.productType} />
        <View
          role="radiogroup"
          {...radioGroupKeys()}
          accessibilityLabel={tr.investments.productType}
          style={{ marginBottom: spacing.md }}
        >
          <TileGrid wanted={3}>
            {INVESTMENT_ASSET_TYPES.map((typeKey) => {
              const selected = typeKey === assetType;
              const Icon = ASSET_TYPE_ICONS[typeKey];
              return (
                <ChoiceTile
                  key={typeKey}
                  label={tr.investments.types[typeKey]}
                  selected={selected}
                  minHeight={76}
                  onPress={() => {
                    setAssetType(typeKey);
                    setMarketCode(null);
                    setName("");
                  }}
                >
                  <Icon accessible={false} size={iconSize.tile} color={selected ? palette.accentText : palette.textSecondary} />
                </ChoiceTile>
              );
            })}
          </TileGrid>
        </View>
        {catalogMode ? (
          <Select
            label={tr.investments.marketProduct}
            options={catalog.map((item) => ({
              value: item.code,
              label: item.label,
              icon: item.assetType === "currency"
                ? item.icon
                : metalMark(item.mark ?? "•", item.metalTone ?? "gold", palette),
            }))}
            value={marketCode}
            onChange={setMarketCode}
            placeholder={tr.investments.marketProduct}
            error={attempted && !effectiveName && !customCatalog ? tr.required.product : null}
            selectedOption={customCatalog ? {
              value: customCode,
              label: assetType === "metal" ? tr.markets.otherMetal : tr.markets.otherCurrency,
            } : undefined}
            onCreate={{
              label: assetType === "metal" ? tr.markets.addOtherMetal : tr.markets.addOtherCurrency,
              run: () => {
                setMarketCode(customCode);
                setName("");
              },
            }}
          />
        ) : null}
        {!catalogMode || customCatalog ? (
          <TextField
            testID="investment-product-name"
            label={tr.investments.productName}
            value={name}
            onChangeText={setName}
            maxLength={INPUT_LIMITS.text}
            examples={tr.placeholders.investmentProduct}
            error={attempted && !effectiveName ? tr.required.name : null}
            style={{ marginBottom: spacing.md }}
          />
        ) : null}
        <TextField label={tr.investments.productNote} value={note} onChangeText={setNote} maxLength={INPUT_LIMITS.note} multiline examples={tr.placeholders.investmentNote} />
      </Card>

      {effectiveName ? (
        <Row gap={spacing.sm} style={{ marginBottom: spacing.md }}>
          <ProductIcon accessible={false} size={iconSize.control} color={palette.accentText} />
          <Body style={{ flex: 1 }}>{effectiveName} · {tr.investments.types[assetType]}</Body>
        </Row>
      ) : null}
      <Button icon={PackagePlus} label={tr.investments.saveProduct} loading={busy} onPress={() => void save()} />
    </Screen>
  );
}
