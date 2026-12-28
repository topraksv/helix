/** Settings tools: calculator and live currency converter. Inner headings are section headings. */

import { Suspense } from "react";
import { View } from "react-native";
import { CalculatorPad, Card, Screen, SectionHeader } from "../../../ui/components";
import { CurrencyConverter } from "../../../ui/currency-converter";
import { tr } from "../../../i18n/tr";
import { WorkspaceSplit } from "../../../ui/workspace-layout";

export default function CalculatorScreen() {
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
          <View testID="converter-tool">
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
