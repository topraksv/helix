import { useState } from "react";
import { Text, View } from "react-native";
import Check from "lucide-react-native/icons/check";
import Pencil from "lucide-react-native/icons/pencil";
import { Button, FieldNote, IconButton, radioChoice, TextField } from "./components";
import { useModalAccessibility } from "../kit/ui/accessibility";
import { Actions, DialogShell } from "../kit/ui/dialog";
import { interactionSurface } from "../kit/ui/interaction";
import { Press } from "../kit/ui/press";
import { tr } from "../i18n/tr";
import {
  MATRIX_COLOR_LABEL_MAX,
  MATRIX_COLOR_TOKENS,
  matrixColorLabel,
  withMatrixColorLabel,
  type MatrixColorLabels,
  type MatrixColorScope,
  type MatrixColorToken,
} from "../domain/matrix-colors";
import { controlSize, iconSize, iconStroke, matrixColorStyle, radius, spacing, type, useTheme } from "./theme";

/** The coloured rule a mark is drawn with on the table, here as wide as the hand needs to tell four of them apart. */
const MARK_EDGE = 4;

/**
 * Contextual colour for a row, column or cell (spec §1.3), opened by holding
 * the target. Four theme hues, each named; renaming renames the hue for the
 * whole account.
 */
export function MatrixColorSheet({
  scope,
  targetLabel,
  current,
  labels,
  onCancel,
  onSelect,
  onRename,
}: {
  scope: MatrixColorScope;
  /** What is being marked, in the owner's own words (a month, an item). */
  targetLabel: string;
  current: MatrixColorToken | null;
  /** The account's own names for the four hues; absent slots use the default. */
  labels: MatrixColorLabels | null;
  onCancel: () => void;
  onSelect: (token: MatrixColorToken | null) => void | Promise<void>;
  /** Rename one hue for the whole account. */
  onRename: (labels: MatrixColorLabels) => void | Promise<void>;
}) {
  const { palette } = useTheme();
  const titleRef = useModalAccessibility(true);
  const [saving, setSaving] = useState(false);
  /** Which hue is being renamed, and the draft name. Only ever one at a time. */
  const [renaming, setRenaming] = useState<MatrixColorToken | null>(null);
  const [draft, setDraft] = useState("");

  const nameOf = (token: MatrixColorToken) => matrixColorLabel(token, labels, tr.matrixColor.token);

  const choose = async (token: MatrixColorToken | null) => {
    if (saving || renaming) return;
    setSaving(true);
    try {
      await onSelect(token);
    } finally {
      setSaving(false);
    }
  };

  const startRename = (token: MatrixColorToken) => {
    setRenaming(token);
    setDraft(nameOf(token));
  };
  const endRename = () => {
    setRenaming(null);
    setDraft("");
  };

  const commitRename = async (token: MatrixColorToken, name: string) => {
    if (saving) return;
    setSaving(true);
    try {
      await onRename(withMatrixColorLabel(labels, token, name));
      endRename();
    } finally {
      setSaving(false);
    }
  };

  const title = tr.matrixColor.title(tr.matrixColor.scope[scope]);
  return (
    <DialogShell title={title} message={tr.matrixColor.hint(targetLabel)} titleRef={titleRef} onDismiss={onCancel}>
      <View testID="matrix-color-sheet">
        <View role="radiogroup" accessibilityLabel={title} style={{ marginTop: spacing.md, gap: spacing.xs }}>
          {MATRIX_COLOR_TOKENS.map((token) => {
            const mark = matrixColorStyle(palette, token);
            const selected = current === token;
            const name = nameOf(token);
            const swatch = { backgroundColor: mark.fill, borderLeftWidth: MARK_EDGE, borderLeftColor: mark.edge, borderRadius: radius.sm } as const;
            if (renaming === token) {
              return (
                <View key={token} testID={`matrix-color-rename-${token}`} style={{ ...swatch, padding: spacing.md }}>
                  <FieldNote note={tr.matrixColor.renameHint}>
                    <TextField
                      label={tr.matrixColor.renameTitle}
                      value={draft}
                      onChangeText={setDraft}
                      maxLength={MATRIX_COLOR_LABEL_MAX}
                      placeholder={tr.matrixColor.renamePlaceholder}
                      autoFocus
                      error={draft.trim() === "" ? tr.matrixColor.renameEmpty : null}
                      style={{ marginBottom: spacing.md }}
                    />
                  </FieldNote>
                  <View style={{ flexDirection: "row", gap: spacing.sm, flexWrap: "wrap" }}>
                    <Button
                      size="sm"
                      testID={`matrix-color-rename-save-${token}`}
                      label={tr.matrixColor.renameSave}
                      disabled={saving || draft.trim() === ""}
                      onPress={() => void commitRename(token, draft)}
                    />
                    <Button size="sm" variant="secondary" label={tr.matrixColor.renameReset} disabled={saving || labels?.[token] == null} onPress={() => void commitRename(token, "")} />
                    <Button size="sm" variant="ghost" label={tr.common.cancel} disabled={saving} onPress={endRename} />
                  </View>
                </View>
              );
            }
            return (
              <View key={token} style={{ flexDirection: "row", alignItems: "center", gap: spacing.xs }}>
                <Press
                  testID={`matrix-color-${token}`}
                  {...radioChoice({ label: tr.matrixColor.option(name), selected, disabled: saving, onPress: () => void choose(token) })}
                  style={(state) => ({
                    ...swatch,
                    flex: 1,
                    minWidth: 0,
                    minHeight: controlSize.minimumTarget,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: spacing.sm,
                    paddingVertical: spacing.sm,
                    paddingHorizontal: spacing.md,
                    ...interactionSurface(palette, state, { base: mark.fill }),
                  })}
                >
                  <Text style={[type.body, { flex: 1, minWidth: 0, color: palette.text }]}>{name}</Text>
                  {/* The tick, not the tint, says which one is on: every row here is coloured. */}
                  {selected ? <Check accessible={false} size={iconSize.control} color={mark.ink} strokeWidth={iconStroke.mark} /> : null}
                </Press>
                <IconButton icon={Pencil} label={tr.matrixColor.rename(name)} disabled={saving} onPress={() => startRename(token)} />
              </View>
            );
          })}
        </View>
        <Actions>
          <Button testID="matrix-color-clear" variant="ghost" label={tr.matrixColor.clear} disabled={saving || renaming != null || current == null} onPress={() => void choose(null)} />
          <Button variant="ghost" label={tr.common.cancel} onPress={onCancel} />
        </Actions>
      </View>
    </DialogShell>
  );
}
