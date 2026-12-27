/**
 * Column/row editor opened from Mali Tablo. It stays in the root stack so
 * closing returns to the table instead of switching to the Settings tab, but
 * reuses the exact same management screens — one implementation and one
 * persisted order behind both entry points.
 */

import { useState } from "react";
import { View } from "react-native";
import CategoriesScreen from "./(tabs)/settings/categories";
import ComputedColumnsScreen from "./(tabs)/settings/computed-columns";
import { tr } from "../i18n/tr";
import { Segmented } from "../kit/ui/segmented";
import { spacing } from "../ui/theme";

export default function ColumnsEditorScreen() {
  const [section, setSection] = useState<"categories" | "computed">("categories");
  const tabs = (
    <View style={{ marginBottom: spacing.md }}>
      <Segmented
        label={tr.settings.categories}
        options={[
          { id: "categories", name: tr.settings.categories },
          { id: "computed", name: tr.settings.computed },
        ]}
        chosen={section}
        onChoose={setSection}
      />
    </View>
  );
  const Editor = section === "categories" ? CategoriesScreen : ComputedColumnsScreen;
  return <Editor header={tabs} back="/(tabs)/cash-flow" />;
}
