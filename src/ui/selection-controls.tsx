/**
 * The two controls that answer a list too long to lay out as chips: the options a select opens, and the grid that
 * picks several. Choosing something never resizes it, and refusal is said in colour rather than by fading.
 */

import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View, type ViewInstance } from "react-native";
import Check from "lucide-react-native/icons/check";
import Minus from "lucide-react-native/icons/minus";
import Plus from "lucide-react-native/icons/plus";
import type { LucideIcon } from "lucide-react-native";
import { INPUT_LIMITS } from "../domain/input";
import { tr } from "../i18n/tr";
import { filterSelectionOptions, type SelectionOption } from "./selection-options";
import { selectionTap, selectionTapIfChanged } from "../kit/ui/haptics";
import { useModalAccessibility } from "../kit/ui/accessibility";
import { DialogShell, useAnswer } from "../kit/ui/dialog";
import { interactionBleed, interactionSurface } from "../kit/ui/interaction";
import { TextField } from "../kit/ui/fields";
import { Body } from "../kit/ui/states";
import { Row } from "./primitives";
import { shouldUseTripleTileGrid } from "./responsive";
import { useContentWidth } from "./viewport";
import { borderWidth, iconSize, radius, spacing, type, useTheme, weight } from "./theme";

const SELECT_ICON_W = 22;
type SelectOptionIcon = string | LucideIcon | React.ReactElement;

export function SelectOptionMark({ icon, color }: { icon: SelectOptionIcon; color: string }) {
  if (typeof icon === "string") {
    return (
      <Text accessible={false} aria-hidden style={[type.body, { width: SELECT_ICON_W, textAlign: "center" }]}>
        {icon}
      </Text>
    );
  }
  if (React.isValidElement(icon)) {
    return <View accessible={false} style={{ width: SELECT_ICON_W, alignItems: "center" }}>{icon}</View>;
  }
  const Icon = icon;
  return (
    <View accessible={false} style={{ width: SELECT_ICON_W, alignItems: "center" }}>
      <Icon size={iconSize.control} color={color} strokeWidth={2} />
    </View>
  );
}

export interface CreateAction { label: string; run: () => void }

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  /**
   * Separate from `label` on purpose. Packing an emoji into the label string
   * left every name starting at a different x — emoji advance widths differ —
   * so a list of categories read as a ragged left edge. Its own fixed column
   * makes the names line up.
   */
  icon?: SelectOptionIcon;
}

/** The list a select opens. Mounted only while open: a category picker carries hundreds of options, and a closed one builds none of them. */
export function SelectOptions<T extends string>({ label, options, value, onChange, onCreate, onClose, returnFocusRef }: {
  label?: string;
  options: readonly SelectOption<T>[];
  value: T | null;
  onChange: (v: T) => void;
  /**
   * A create action under the options.
   *
   * A "manage payment sources" button beside the field would say the right
   * thing in the wrong place — you learn you have nothing to pick only after
   * opening the picker. Living
   * here it is also there when the list is NOT empty, which is when "none of
   * these" actually happens.
   */
  onCreate?: CreateAction | readonly CreateAction[];
  onClose: () => void;
  returnFocusRef: React.RefObject<ViewInstance | null>;
}) {
  const { palette } = useTheme();
  // A create action opens a prompt or a screen of its own, which takes over only once the sheet has given its field the focus back.
  const { visible, answer, gone } = useAnswer<CreateAction>((create) => {
    onClose();
    create.run();
  });
  const titleRef = useModalAccessibility(visible, undefined, { returnTo: returnFocusRef });
  const name = label ?? tr.a11y.selectOption;
  return (
    <DialogShell title={name} titleRef={titleRef} visible={visible} onGone={gone} onDismiss={onClose} detents>
      <View role="radiogroup" accessibilityLabel={name}>
        {options.map((option, index) => {
          const selected = option.value === value;
          return (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              aria-checked={selected}
              accessibilityState={{ checked: selected, selected }}
              onPress={() => {
                selectionTapIfChanged(value, option.value);
                onChange(option.value);
                onClose();
              }}
              style={(state) => ({
                ...interactionBleed(),
                paddingVertical: spacing.md,
                borderTopWidth: index === 0 ? 0 : StyleSheet.hairlineWidth,
                borderTopColor: palette.border,
                ...interactionSurface(palette, state, {
                  base: selected ? palette.primarySoft : "transparent",
                }),
              })}
            >
              <Row gap={spacing.sm}>
                {option.icon ? (
                  // Decorative: the mark repeats the adjacent name,
                  // so it stays out of the accessible option label.
                  <SelectOptionMark
                    icon={option.icon}
                    color={selected ? palette.primaryText : palette.textSecondary}
                  />
                ) : null}
                <Text
                  style={[
                    type.body,
                    {
                      flex: 1,
                      color: selected ? palette.primaryText : palette.text,
                      fontWeight: selected ? weight.semibold : weight.regular,
                    },
                  ]}
                >
                  {option.label}
                </Text>
              </Row>
            </Pressable>
          );
        })}
      </View>
      {(onCreate == null ? [] : "label" in onCreate ? [onCreate] : onCreate).map((create) => (
        <Pressable
          key={create.label}
          accessibilityRole="button"
          accessibilityLabel={create.label}
          onPress={() => answer(create)}
          style={(state) => ({
            ...interactionBleed(),
            paddingVertical: spacing.md,
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: palette.border,
            ...interactionSurface(palette, state),
          })}
        >
          <Row gap={spacing.sm}>
            <Plus accessible={false} size={iconSize.control} color={palette.primary} style={{ width: SELECT_ICON_W }} />
            <Text style={[type.body, { flex: 1, color: palette.primaryText, fontWeight: weight.medium }]}>
              {create.label}
            </Text>
          </Row>
        </Pressable>
      ))}
    </DialogShell>
  );
}

/**
 * A wrapping grid of multi-select tiles: icon column, label, check when picked.
 *
 * Built for the computed-column buckets, then reused for the suggested-items
 * template — the two screens ask the same question ("which of these do you
 * want?") of the same kind of thing, so they read as one control instead of a
 * grid on one screen and a chip row on the other. `tone` only chooses the accent
 * pair; the geometry is identical in every use, which is the point.
 */

export function SelectionGrid({
  options,
  values,
  onToggle,
  tone = "plus",
  countLabel,
  readOnly = false,
  searchable = false,
  emptyMessage,
}: {
  options: SelectionOption[];
  values: string[];
  onToggle: (value: string) => void;
  tone?: "plus" | "minus";
  /** Optional pill above the grid, e.g. "3 selected". */
  countLabel?: string;
  /** The same names as a summary that nothing answers. */
  readOnly?: boolean;
  searchable?: boolean;
  emptyMessage?: string;
}) {
  const { palette } = useTheme();
  const contentWidth = useContentWidth();
  const [query, setQuery] = useState("");
  const selectedColor = tone === "plus" ? palette.primary : palette.negative;
  const selectedSoft = tone === "plus" ? palette.primarySoft : palette.negative + "18";
  const selectedInk = tone === "plus" ? palette.primaryText : palette.negativeText;
  const filtered = filterSelectionOptions(options, query);

  return (
    <View>
      {searchable && options.length > 0 ? (
        <TextField
          label={tr.selection.searchLabel}
          value={query}
          onChangeText={setQuery}
          placeholder={tr.selection.searchPlaceholder}
          autoCapitalize="none"
          maxLength={INPUT_LIMITS.text}
          returnKeyType="search"
          editable={!readOnly}
          style={{ marginBottom: spacing.md }}
        />
      ) : null}
      {countLabel ? (
        <View style={{ flexDirection: "row", justifyContent: "flex-end", marginBottom: spacing.xs }}>
          <View style={{ borderRadius: radius.full, backgroundColor: selectedSoft, paddingHorizontal: spacing.sm, paddingVertical: 3 }}>
            <Text style={[type.small, { color: selectedInk, fontWeight: weight.semibold }]}>{countLabel}</Text>
          </View>
        </View>
      ) : null}
      {options.length === 0 || filtered.length === 0 ? (
        <View accessibilityLiveRegion="polite" style={{ backgroundColor: palette.surfaceAlt, borderRadius: radius.sm, padding: spacing.md, marginBottom: spacing.md }}>
          <Body muted>{options.length === 0 ? (emptyMessage ?? tr.selection.empty) : tr.selection.noResults}</Body>
        </View>
      ) : (
        <View
          role="group"
          style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginBottom: spacing.md }}
        >
          {filtered.map((option) => {
            const selected = values.includes(option.value);
            return (
              <Pressable
                key={option.value}
                accessibilityRole="checkbox"
                aria-checked={selected}
                accessibilityState={{ checked: selected, selected, disabled: readOnly }}
                disabled={readOnly}
                onPress={() => {
                  selectionTap();
                  onToggle(option.value);
                }}
                style={(state) => ({
                  flexBasis: shouldUseTripleTileGrid(contentWidth) ? "31%" : "47%",
                  flexGrow: 1,
                  minWidth: 0,
                  minHeight: 48,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: spacing.sm,
                  paddingHorizontal: spacing.sm,
                  paddingVertical: spacing.sm,
                  borderRadius: radius.md,
                  // Constant weight, like every other chosen surface: a ring
                  // that thickens moves the tiles that wrap after it.
                  borderWidth: borderWidth.outline,
                  // Read only, it is a mark and a name with no box: a box asks to be pressed.
                  borderColor: readOnly ? "transparent" : selected ? selectedColor : palette.controlBorder,
                  ...interactionSurface(palette, state, { base: readOnly ? undefined : selected ? selectedSoft : palette.surfaceAlt, enabled: !readOnly }),
                })}
              >
                <View
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: radius.md,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: selected ? selectedColor : palette.surface,
                  }}
                >
                  {selected ? (
                    <Check accessible={false} size={15} color={tone === "plus" ? palette.onPrimary : palette.onDestructive} strokeWidth={2.4} />
                  ) : option.icon ? (
                    <option.icon accessible={false} size={iconSize.compact} color={palette.textSecondary} strokeWidth={2} />
                  ) : tone === "plus" ? (
                    <Plus accessible={false} size={14} color={palette.textSecondary} />
                  ) : (
                    <Minus accessible={false} size={14} color={palette.textSecondary} />
                  )}
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={[type.small, { color: selected ? selectedInk : palette.text, fontWeight: weight.semibold }]}>{option.label}</Text>
                  {option.detail ? <Text style={[type.caption, { color: palette.textSecondary }]}>{option.detail}</Text> : null}
                </View>
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}
