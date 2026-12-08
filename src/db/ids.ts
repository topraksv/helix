/**
 * Row id generation.
 * - Fresh user actions get time-ordered UUIDv7 (good index locality).
 * - Rows with a natural key (settings, fx_rates, expected payments,
 *   plan-generated transactions) get a DETERMINISTIC id derived from that
 *   key, so two devices generating the same logical row converge on the
 *   same primary key instead of creating sync duplicates.
 */

import { uuidv7 } from "uuidv7";

export function newId(): string {
  return uuidv7();
}

export { deterministicId } from "../kit/db/ids";

export const naturalKeys = {
  setting: (userId: string, key: string) => `setting:${userId}:${key}`,
  /** Exactly one "self" person per account; every device converges on this id. */
  selfPerson: (userId: string) => `person-self:${userId}`,
  /** Onboarding-seeded rows use deterministic ids so re-entering setup (e.g.
   *  after a reload, or opening an importer then committing) upserts the same
   *  rows instead of duplicating the whole workspace. Watch-only persons are
   *  keyed by their slot; the self person keeps `selfPerson` above. */
  onboardingPerson: (userId: string, index: number) => `person-onboarding:${userId}:${index}`,
  onboardingSource: (userId: string, index: number) => `source-onboarding:${userId}:${index}`,
  /** Template categories are keyed by (lowercased) name — the template names are
   *  fixed and unique, so a re-seed converges and a later import matches by name. */
  seedCategory: (userId: string, name: string) => `category-seed:${userId}:${name.toLocaleLowerCase("tr-TR")}`,
  fxRate: (userId: string, currency: string, rateDate: string) => `fx:${userId}:${currency}:${rateDate}`,
  expected: (userId: string, kind: string, refId: string, dueDate: string) =>
    `expected:${userId}:${kind}:${refId}:${dueDate}`,
  installmentTx: (planId: string, installmentNo: number) => `insttx:${planId}:${installmentNo}`,
  /** One immutable credit-card statement row per card and statement month. */
  cardStatement: (userId: string, sourceId: string, periodMonth: string) =>
    `cardstatement:${userId}:${sourceId}:${periodMonth}`,
  /** The transaction created by confirming an expected item. Deterministic so
   *  a double-tap or two devices confirming concurrently converge on ONE
   *  transaction instead of duplicating the payment. */
  confirmTx: (expectedId: string) => `confirmtx:${expectedId}`,
  /** One note per (month, category) cell — deterministic so re-import overwrites. */
  cellNote: (userId: string, month: string, categoryId: string) => `cellnote:${userId}:${month}:${categoryId}`,
  /** One monthly target per expense category; edits and multi-device writes converge. */
  categoryBudget: (userId: string, month: string, categoryId: string) => `budget:${userId}:${month}:${categoryId}`,
  /** The "set current balance" reconciliation adjustment for a given day —
   *  deterministic so re-correcting the same day updates one row instead of
   *  stacking a new adjustment each time. */
  balanceAdjustment: (userId: string, date: string) => `baladj:${userId}:${date}`,
  /** One declared opening balance per month — re-declaring a month updates it,
   *  and it never shares an id with that day's reconciliation row. */
  monthOpeningDeclaration: (userId: string, month: string) => `baldecl:${userId}:${month}`,
  /** The one payoff row an early closure writes for a plan, so closing twice
   *  (or on two devices) converges on one payment. */
  planPayoff: (planId: string) => `planpayoff:${planId}`,
  /** Exactly one global investment wallet profile per account. */
  investmentProfile: (userId: string) => `investment-profile:${userId}`,
  /** A payment source (card) created from a spreadsheet import, keyed by name so
   *  the same card mentioned across many months/years converges to one source. */
  importSource: (userId: string, name: string) => `impsource:${userId}:${name.toLocaleLowerCase("tr-TR")}`,
  /** An installment plan reconstructed from an import comment. Keyed by
   *  (item, monthly amount, count, start) — deliberately NOT by card, because the
   *  same purchase can be tracked under a card's evolving names across years (a
   *  card gets renamed); keying on the card would double-count it. So the same
   *  plan, whatever card names it appears under, collapses to one. */
  importInstallmentPlan: (userId: string, name: string, monthlyMinor: number, total: number, startMonth: string) =>
    `impplan:${userId}:${name.toLocaleLowerCase("tr-TR")}:${monthlyMinor}:${total}:${startMonth}`,
  /** The credit-card installment column, migrated from a hard-coded column to
   *  an ordinary computed column exactly once per account. */
  ccColumn: (userId: string) => `computed-cc-installment:${userId}`,
  /** One colour per marked target — re-colouring updates the same row on every
   *  device instead of stacking marks that disagree about one cell. */
  matrixColor: (userId: string, scope: string, itemKey: string, month: string) =>
    `matrixcolor:${userId}:${scope}:${itemKey}:${month}`,
  /** A transaction created from one statement line. Deterministic on the line's
   *  own identity, so re-importing the same statement converges on one row. */
  statementTx: (userId: string, importKey: string) => `stmttx:${userId}:${importKey}`,
};
