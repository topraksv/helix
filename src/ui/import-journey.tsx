/** The picture of steps the setup and both importers (workbook, card statement) share, and the importers' own artwork. */

import { Fragment, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import ArrowRight from "lucide-react-native/icons/arrow-right";
import FileCheck2 from "lucide-react-native/icons/file-check-corner";
import ScanLine from "lucide-react-native/icons/scan-line";
import TableProperties from "lucide-react-native/icons/table-properties";
import type { LucideIcon } from "lucide-react-native";
import { Body, Card, SuccessPop } from "./components";
import { tr } from "../i18n/tr";
import { circle, controlSize, iconSize, iconStroke, maxFontScale, radius, spacing, type, useTheme, weight } from "./theme";

/**
 * The picture both importers draw: a document on the left, an arrow that
 * becomes a tick, and the Helix surface it lands in on the right.
 */
export function ImportArtwork({
  ready,
  destinationIcon: Destination,
  children,
}: {
  ready: boolean;
  destinationIcon: LucideIcon;
  /** The source document's interior, which is the one thing that differs. */
  children: ReactNode;
}) {
  const { palette } = useTheme();
  return (
    <View accessible={false} style={{ width: 172, height: 112, alignItems: "center", justifyContent: "center" }}>
      <View
        style={{
          position: "absolute",
          left: 2,
          top: 8,
          width: 88,
          height: 96,
          padding: spacing.sm,
          borderRadius: radius.md,
          borderWidth: 1,
          borderColor: palette.border,
          backgroundColor: palette.surface,
        }}
      >
        {children}
      </View>
      <View
        style={{
          position: "absolute",
          right: 0,
          bottom: 14,
          width: 78,
          height: 70,
          padding: spacing.sm,
          borderRadius: radius.md,
          borderWidth: 1,
          borderColor: ready ? palette.positive : palette.border,
          backgroundColor: palette.primarySoft,
        }}
      >
        <View style={{ alignItems: "flex-end" }}>
          <Destination accessible={false} size={20} color={palette.primaryText} />
        </View>
        <View style={{ width: 51, height: 5, borderRadius: 3, backgroundColor: palette.primary, marginTop: spacing.sm }} />
        <View style={{ width: 38, height: 4, borderRadius: 2, backgroundColor: palette.border, marginTop: 5 }} />
      </View>
      {/* Last, or the surface it points at would lie over its half. */}
      <View style={{ position: "absolute", left: 78, width: 30, height: 30, borderRadius: circle(30), alignItems: "center", justifyContent: "center", backgroundColor: ready ? palette.positive : palette.primary }}>
        {ready ? <FileCheck2 accessible={false} size={17} color={palette.onPrimary} /> : <ArrowRight accessible={false} size={17} color={palette.onPrimary} />}
      </View>
    </View>
  );
}

/** The bulleted lines of an importer's guide. */
export function GuideBullets({ items }: { items: readonly string[] }) {
  const { palette } = useTheme();
  return (
    <>
      {items.map((line) => (
        <View key={line} style={{ flexDirection: "row", marginBottom: spacing.xs }}>
          <Text style={[type.small, { color: palette.primaryText, marginRight: spacing.xs }]}>•</Text>
          <Text style={[type.small, { color: palette.textSecondary, flex: 1 }]}>{line}</Text>
        </View>
      ))}
    </>
  );
}

/** The card both importers open with: the artwork beside a title, a line of text and the pick button. */
export function ImportHero({ wide, artwork, title, body, children }: {
  wide: boolean;
  artwork: ReactNode;
  title: string;
  body: string;
  children: ReactNode;
}) {
  const { palette } = useTheme();
  return (
    <Card>
      <View style={{ flexDirection: wide ? "row" : "column", alignItems: "center", gap: spacing.lg }}>
        {artwork}
        <View style={{ flex: 1, minWidth: 0, alignSelf: "stretch", justifyContent: "center" }}>
          <Text style={[type.heading, { color: palette.textStrong }]}>{title}</Text>
          <Body muted style={{ marginTop: spacing.xs, marginBottom: spacing.md }}>{body}</Body>
          {children}
        </View>
      </View>
    </Card>
  );
}

/** How far along the import is: file chosen, reviewed, written. */
export type ImportStage = 0 | 1 | 2;

export function ImportJourney({ stage, fileIcon }: { stage: ImportStage; fileIcon: LucideIcon }) {
  return (
    <StepPicture
      stage={stage}
      steps={[
        { label: tr.importer.stepFile, icon: fileIcon },
        { label: tr.importer.stepReview, icon: ScanLine },
        { label: tr.importer.stepImport, icon: TableProperties },
      ]}
    />
  );
}

/** Steps in a row, lit as far as `stage`, drawn as the sign-in screen draws its own (`(auth)/sign-in.tsx`). */
export function StepPicture({ steps, stage }: { steps: readonly { label: string; icon: LucideIcon }[]; stage: number }) {
  const { palette } = useTheme();
  return (
    <Card>
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={steps.map((step, index) => (index === stage ? `${step.label} (${tr.importer.currentStep})` : step.label)).join(", ")}
        style={{ flexDirection: "row", alignItems: "flex-start", gap: spacing.sm }}
      >
        {steps.map(({ label, icon: Icon }, index) => {
          const lit = index <= stage;
          const tile = (
            <View style={{ width: controlSize.compact, height: controlSize.compact, borderRadius: radius.md, alignItems: "center", justifyContent: "center", backgroundColor: lit ? palette.primary : palette.surfaceAlt }}>
              <Icon accessible={false} size={iconSize.control} strokeWidth={iconStroke.regular} color={lit ? palette.onPrimary : palette.textSecondary} />
            </View>
          );
          return (
            <Fragment key={label}>
              {index > 0 ? <View style={{ flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: palette.controlBorder, marginTop: controlSize.compact / 2 }} /> : null}
              <View style={{ flexShrink: 1, alignItems: "center", gap: spacing.xs }}>
                {/* Keyed on the stage, so a step just reached lands: an import is the longest wait here and has to be seen to advance. */}
                {index === stage && stage > 0 ? <SuccessPop key={`at-${stage}`}>{tile}</SuccessPop> : tile}
                <Text maxFontSizeMultiplier={maxFontScale.measuredBox} style={[type.small, { color: lit ? palette.text : palette.textSecondary, fontWeight: lit ? weight.semibold : weight.regular, textAlign: "center" }]}>{label}</Text>
              </View>
            </Fragment>
          );
        })}
      </View>
    </Card>
  );
}
