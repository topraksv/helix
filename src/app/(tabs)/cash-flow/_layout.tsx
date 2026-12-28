import { Stack } from "expo-router";
import { tr } from "../../../i18n/tr";
import { pageScreenOptions } from "../../../ui/header-bar";
import { useTheme } from "../../../ui/theme";

export const unstable_settings = { initialRouteName: "index" };

export default function CashflowLayout() {
  const { palette } = useTheme();
  return (
    <Stack screenOptions={{ ...pageScreenOptions(palette), headerShown: false }}>
      <Stack.Screen name="index" />
      <Stack.Screen name="[month]" options={{ title: tr.cashflow.monthDetail }} />
      <Stack.Screen name="item" options={{ title: tr.cashflow.monthDetail }} />
      <Stack.Screen name="analytics" options={{ title: tr.analysis.title }} />
      <Stack.Screen name="installments" options={{ title: tr.installments.title }} />
    </Stack>
  );
}
