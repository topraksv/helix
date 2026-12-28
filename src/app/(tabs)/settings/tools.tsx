/** Settings tools: calculator and live currency converter. Inner headings are section headings. */

import { Suspense } from "react";
import { View } from "react-native";
import { shouldUseWideWorkspace } from "../../../ui/responsive";
import { useContentWidth } from "../../../ui/viewport";
import { CalculatorPad, Card, Screen, SectionHeader } from "../../../ui/components";
import { CurrencyConverter } from "../../../ui/currency-converter";
import { tr } from "../../../i18n/tr";
import { spacing } from "../../../ui/theme";
import { WorkspaceSplit } from "../../../ui/workspace-layout";

export default function CalculatorScreen() {
  const wide = shouldUseWideWorkspace(useContentWidth());
  return (
    <Screen title={tr.settings.toolsDestination} back="/(tabs)/settings" width="workspace">
      <WorkspaceSplit
        testID="calculator-workspace"
        primaryWeight={1}
        secondaryWeight={1}
        primary={(
          <View testID="calculator-tool">
            <SectionHeader>{tr.calc.title}</SectionHeader>
            <Card>
              <Suspense fallback={null}>
                <CalculatorPad />
              </Suspense>
            </Card>
          </View>
        )}
        secondary={(
          <View testID="converter-tool" style={wide ? undefined : { marginTop: spacing.xl }}>
            <SectionHeader>{tr.calc.converterTitle}</SectionHeader>
            <Card>
              <CurrencyConverter />
            </Card>
          </View>
        )}
      />
    </Screen>
  );
}
