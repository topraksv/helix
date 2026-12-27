import { useState } from "react";
import { Text, View } from "react-native";
import PackagePlus from "lucide-react-native/icons/package-plus";
import Shapes from "lucide-react-native/icons/shapes";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { saveInvestmentProduct } from "../../../data/repo";
import { useInvestmentProfilesState, useUserId } from "../../../data/hooks";
import { INVESTMENT_MARKET_TITLES } from "../../../domain/investment-catalog";
import { INVESTMENT_ASSET_TYPES, type InvestmentAssetType, type InvestmentOperationKind } from "../../../domain/investments";
import { ASSET_TYPE_ICONS } from "../../../ui/category-icon";
import { userMessage } from "../../../kit/domain/user-error";
import { tr } from "../../../i18n/tr";
import { scheduleSync } from "../../../sync/engine";
import { Body, Button, Card, ChoiceTile, DataStateNotice, Field, PanelHeader, Screen, Select } from "../../../ui/components";
import { appAlert } from "../../../kit/ui/dialog";
import { navigateBack } from "../../../kit/ui/navigation";
import { useDirtyExitGuard, useDraftDirty } from "../../../kit/ui/dirty-exit";
import { useRotatingPlaceholder } from "../../../kit/ui/placeholders";
import { appType, type Palette, radius, spacing, type, useTheme, weight } from "../../../ui/theme";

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
      <Text style={[type.small, { color: colors.color, fontWeight: weight.bold, fontSize: appType.micro.fontSize, lineHeight: appType.micro.fontSize * 1.2 }]}>{mark}</Text>
    </View>
  );
}

export default function InvestmentProductScreen() {
  const router = useRouter();
  const { next } = useLocalSearchParams<{ next?: string }>();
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
  const productPlaceholder = useRotatingPlaceholder(tr.placeholders.investmentProduct);
  const notePlaceholder = useRotatingPlaceholder(tr.placeholders.investmentNote);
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
    return <Screen><DataStateNotice status={profilesState.status} retry={profilesState.retry} /></Screen>;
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
        if (nextOperation) {
          router.replace({ pathname: "/investments/operation", params: { kind: nextOperation, productId: id } });
        } else {
          navigateBack(router, "/(tabs)/investments");
        }
      });
    } catch (error) {
      void appAlert(userMessage(error, tr.errors.saveFailed), tr.errors.title);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen width="form">
      <Card style={{ marginBottom: spacing.lg }}>
        <PanelHeader icon={Shapes} title={tr.investments.productType} />
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel={tr.investments.productType}
          style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginBottom: spacing.md }}
        >
          {INVESTMENT_ASSET_TYPES.map((typeKey) => {
            const selected = typeKey === assetType;
            const Icon = ASSET_TYPE_ICONS[typeKey];
            return (
              <ChoiceTile
                key={typeKey}
                label={tr.investments.types[typeKey]}
                selected={selected}
                basis={102}
                minHeight={76}
                onPress={() => {
                  setAssetType(typeKey);
                  setMarketCode(null);
                  setName("");
                }}
              >
                <Icon accessible={false} size={22} color={selected ? palette.primaryText : palette.textSecondary} />
              </ChoiceTile>
            );
          })}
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
          <Field
            testID="investment-product-name"
            label={tr.investments.productName}
            value={name}
            onChangeText={setName}
            placeholder={productPlaceholder}
            error={attempted && !effectiveName ? tr.required.name : null}
          />
        ) : null}
        <Field label={tr.investments.productNote} value={note} onChangeText={setNote} multiline placeholder={notePlaceholder} />
      </Card>

      {effectiveName ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, backgroundColor: palette.surfaceAlt, marginBottom: spacing.lg }}>
          <ProductIcon accessible={false} size={20} color={palette.primaryText} />
          <Body style={{ flex: 1 }}>{effectiveName} · {tr.investments.types[assetType]}</Body>
        </View>
      ) : null}
      <Button icon={PackagePlus} label={tr.investments.saveProduct} loading={busy} onPress={() => void save()} />
    </Screen>
  );
}
