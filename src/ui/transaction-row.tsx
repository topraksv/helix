/**
 * Shared transaction row for the virtualized lists (month detail, cell editor,
 * analysis search). Pure layout: callers compose the date/meta text and decide
 * the surrounding card styling, so the row stays cheap to mount in a FlatList.
 * A row carrying documents says so here rather than only on the detail screen
 * (spec §2.6).
 */

import { StyleSheet, Text, View, type ViewStyle } from "react-native";
import Paperclip from "lucide-react-native/icons/paperclip";
import Pencil from "lucide-react-native/icons/pencil";
import Repeat from "lucide-react-native/icons/repeat";
import Trash from "lucide-react-native/icons/trash";
import { expectationEffect, type PlannedExpectation } from "../domain/expected";
import { isWorkbookRemainderRow } from "../domain/transactions";
import { isWalletDraw } from "../domain/balance-declaration";
import type { ISODate } from "../domain/calendar";
import type { TransactionType } from "../domain/types";
import { dateLabel, tr } from "../i18n/tr";
import { pane } from "../kit/ui/glass";
import { useReduceTransparency } from "../kit/ui/glass-state";
import { Amount, Body, cardEdge, Divider, IconButton, Row, Spread, StatusPill } from "./components";
import { density, offset, radius, spacing, type, useTheme, weight } from "./theme";

/**
 * The card's look for one row of a virtualised list, whose rows cannot share a `Card`. A row that is the whole card
 * wears the glass; a slice of one takes the same tint without its blur and its rim, which would draw a seam at every
 * row, and a hairline where the card ends.
 */
export function useCardSlice(): (at: { first: boolean; last: boolean }) => ViewStyle {
  const { palette, scheme } = useTheme();
  const glass = pane(scheme, "card", useReduceTransparency());
  return ({ first, last }) => {
    const below = last ? spacing.md : 0;
    if (first && last) return { ...glass, ...cardEdge(scheme), paddingVertical: 0, marginBottom: below };
    const corner = { top: first ? radius.xl : 0, bottom: last ? radius.xl : 0 };
    return {
      backgroundColor: glass.backgroundColor,
      paddingHorizontal: density.list.cardPadding,
      marginBottom: below,
      borderCurve: "continuous",
      borderTopLeftRadius: corner.top,
      borderTopRightRadius: corner.top,
      borderBottomLeftRadius: corner.bottom,
      borderBottomRightRadius: corner.bottom,
      borderColor: palette.border,
      borderLeftWidth: StyleSheet.hairlineWidth,
      borderRightWidth: StyleSheet.hairlineWidth,
      borderTopWidth: first ? StyleSheet.hairlineWidth : 0,
      borderBottomWidth: last ? StyleSheet.hairlineWidth : 0,
    };
  };
}

/**
 * A row action named by what tells two rows apart (UI.md §4): two purchases of
 * one day in one group were both "Sil · 3 Ekim 2026", and two of one merchant
 * on different days would both be "Sil · MIGROS" without the date.
 */
const actionLabel = (verb: string, title: string | null, dateText: string) => [verb, title, dateText].filter(Boolean).join(" · ");

export type TransactionBadge = { text: string };

/** The marker a row wears when it is a workbook remainder or a reversal, so the three lists name them alike. */
export function transactionBadge(
  t: Parameters<typeof isWorkbookRemainderRow>[0] & { type: TransactionType; amountTryMinor: number; paymentSourceId: string | null; effectiveDate: ISODate },
  walletStarts: ReadonlyMap<string, ISODate>,
): TransactionBadge | null {
  if (isWorkbookRemainderRow(t)) return { text: tr.analysis.remainderBadge };
  if (isWalletDraw(t, walletStarts)) return { text: tr.sources.walletPaid };
  return t.amountTryMinor < 0 ? { text: tr.tx.reversalLabel(t.type) } : null;
}

export function TransactionRow({
  installmentTitle,
  dateText,
  note,
  pending,
  reversalBadge,
  hasDocuments,
  automatic,
  amountMinor,
  onEdit,
  onDelete,
  divider,
}: {
  installmentTitle: string | null;
  dateText: string;
  note: string | null;
  pending: boolean;
  reversalBadge: TransactionBadge | null;
  /** A document is filed against this row (spec §2.6). */
  hasDocuments?: boolean;
  /** Auto-pay recorded it paid; the owner never confirmed it. */
  automatic?: boolean;
  amountMinor: number;
  onEdit: () => void;
  onDelete?: () => void;
  divider: boolean;
}) {
  const { palette } = useTheme();
  const title = installmentTitle ?? note;
  return (
    <View>
      <Spread style={{ paddingVertical: spacing.sm }}>
        <View style={{ flex: 1 }}>
          {/* What it was leads; when and what kind follows. */}
          {title ? (
            <>
              <Body style={{ fontWeight: weight.medium }}>{title}</Body>
              <Body muted style={type.small}>{dateText}</Body>
            </>
          ) : (
            <Body>{dateText}</Body>
          )}
          {note && note !== title ? (
            <Text style={[type.small, { color: palette.textSecondary }]}>{note}</Text>
          ) : null}
          {reversalBadge || pending || hasDocuments || automatic ? (
            <Row gap={spacing.sm} style={{ marginTop: offset.tight, flexWrap: "wrap" }}>
              {reversalBadge ? <StatusPill tone="muted" label={reversalBadge.text} /> : null}
              {pending ? <StatusPill label={tr.tx.futureNote} tone="warning" /> : null}
              {automatic ? <StatusPill tone="muted" icon={Repeat} label={tr.tx.autoConfirmed} /> : null}
              {hasDocuments ? <StatusPill tone="muted" icon={Paperclip} label={tr.attachments.onTransaction} /> : null}
            </Row>
          ) : null}
        </View>
        <Row gap={spacing.xs}>
          <Amount minor={amountMinor} />
          <Row gap={0}>
            <IconButton icon={Pencil} label={actionLabel(tr.common.edit, title, dateText)} onPress={onEdit} />
            {onDelete ? <IconButton icon={Trash} tone="danger" label={actionLabel(tr.common.delete, title, dateText)} onPress={onDelete} /> : null}
          </Row>
        </Row>
      </Spread>
      {divider ? <Divider flush /> : null}
    </View>
  );
}

/**
 * A rule's unpaid occurrence, listed beside the rows because the cell counts it
 * (`plannedExpectations`). It has no delete: an occurrence belongs to its rule,
 * which is where editing it leads.
 */
export function ExpectationRow({ item, onEdit, divider }: { item: PlannedExpectation; onEdit: () => void; divider: boolean }) {
  return (
    <TransactionRow
      installmentTitle={null}
      note={item.name ?? tr.common.paymentFallback}
      dateText={`${dateLabel(item.dueDate)}  ·  ${tr.cashflow.plannedExpectation(item.direction === "in")}`}
      pending
      reversalBadge={null}
      amountMinor={expectationEffect(item)}
      onEdit={onEdit}
      divider={divider}
    />
  );
}
