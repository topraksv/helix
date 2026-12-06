/**
 * Spreadsheet (xlsx/xlsm/csv/ods) import: parses the user's historical budget
 * workbook into month × category aggregates that flow straight into the Mali
 * Tablo (spec §8.3). Every sheet is parsed independently (one sheet per year
 * is common), so different years keep their own column sets. Pure
 * parsing/mapping lives here (unit-testable); the wizard screen only renders
 * the preview and confirms.
 *
 * Rich cells: besides the computed value we capture the cell's *formula* (to
 * split a literal sum like "=500+300+700" into separate line items) and its
 * *comment* (to label those items or annotate the cell). Reading is cell-by-cell
 * over the sheet range so formulas (`.f`) and comments (`.c`) survive — SheetJS'
 * `sheet_to_json` would drop both.
 */

import type * as XLSXTypes from "xlsx";
import { tr } from "../i18n/tr";
import { UserFacingError } from "../kit/domain/user-error";
import { clampToInputLimit } from "../domain/input";
import { addMonthsToKey, todayISO, yearOf, type MonthKey } from "../kit/domain/dates";
import { MAX_INSTALLMENT_COUNT } from "../domain/installments";
import { isSupportedMinorAmount, roundHalfAwayFromZero, type Minor } from "../domain/money";
import { readInvestmentSheet, readSubscriptionSheet, WORKBOOK_SHEETS, type InvestmentRecord, type RecordProblem, type SubscriptionRecord } from "../domain/workbook-format";

export const MAX_WORKBOOK_BYTES = 15 * 1024 * 1024;
const MAX_WORKBOOK_SHEETS = 100;
const MAX_WORKBOOK_ROWS_PER_SHEET = 20_000;
const MAX_WORKBOOK_COLUMNS_PER_SHEET = 500;
const MAX_WORKBOOK_CELLS = 750_000;
const MAX_CELL_TEXT_LENGTH = 20_000;
const MAX_ZIP_ENTRIES = 2_048;
const MAX_ZIP_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
const MAX_ZIP_ENTRY_BYTES = 32 * 1024 * 1024;
const MAX_ZIP_RATIO = 200;

type XlsxModule = typeof import("xlsx");

/** One spreadsheet cell, with its value plus any formula/comment metadata. */
export interface CellData {
  /** Computed value in minor units (null = empty). Includes negatives. */
  valueMinor: Minor | null;
  /** Literal-only formula ("500+300+700") split into signed parts; else null. */
  formulaParts: Minor[] | null;
  /** Full comment text (joined), or null. */
  comment: string | null;
  /** Comment lines parsed into "label (+ optional amount)"; null if no comment. */
  commentParts: { label: string; amountMinor: Minor | null }[] | null;
}

interface ParsedColumn {
  label: string;
  kindGuess: "expense" | "income";
  isInvestment: boolean;
  /**
   * A balance or a running total: excluded from the import by DEFAULT, because
   * importing a sum of the columns beside it counts that month twice.
   *
   * A default rather than a verdict. The parser reads a heading, and a heading
   * is the one part of a personal spreadsheet nobody else wrote the rules for.
   */
  balanceLike: boolean;
  /** Payment day pulled off the header ("Elektrik 06" → 6); null if none. Used
   *  to place the month's row on its real due day instead of a flat 15th. */
  dueDay: number | null;
}

export interface ParsedSheet {
  sheetName: string;
  /** Dominant year of the month block (drives per-year column membership). */
  year: number;
  months: MonthKey[];
  columns: ParsedColumn[];
  /** cells[monthIndex][columnIndex]. */
  cells: CellData[][];
  /** Balance/derived column labels, excluded by default and offered back. */
  skippedColumns: string[];
  /**
   * Heading of the column the parser reads as the month-opening balance
   * ("Ay Başında Eldeki Para"), or null when no heading looks like one.
   *
   * The LABEL rather than a figure: which month's figure to anchor on is the
   * importer's question, not the parser's, and it depends on which years the
   * owner is importing.
   */
  openingColumn: string | null;
  /**
   * Every balance-like column that carries a readable figure in the first
   * month, with that figure.
   *
   * The parser guesses which of them is the month-opening balance from its
   * heading, and a heading is the one part of a personal spreadsheet nobody
   * else wrote the rules for: "Toplam", "Ay Sonu" and "Devreden" are all
   * somebody's opening balance and none of them is anybody else's. The guess
   * is a default; this list is what makes it correctable.
   */
  openingCandidates: { label: string; month: MonthKey; minor: Minor }[];
}

interface UnparsedSheet {
  sheetName: string;
  reason: string;
}

export interface WorkbookRecords {
  subscriptions: SubscriptionRecord[];
  investments: InvestmentRecord[];
  problems: RecordProblem[];
}

export interface ParsedWorkbook {
  sheets: ParsedSheet[];
  unparsed: UnparsedSheet[];
  /** Card/section names the workbook marks "ℹ️ informational — not in totals"
   *  (e.g. a family member's card). Their installments are tracked but excluded
   *  from the ledger so they don't wrongly hit the balance. */
  informationalCards: string[];
  /** Helix's own Abonelikler and Yatırımlar sheets, read back as records. */
  records: WorkbookRecords;
}

/** Minimal cell shape mirroring SheetJS ({ v: value, f: formula, c: comments }). */
export interface RawCell {
  v: unknown;
  f?: string;
  c?: { t?: string }[];
}

const MONTH_NAMES = tr.months.map((m) => m.toLocaleLowerCase("tr-TR"));
const MONTH_ABBR = MONTH_NAMES.map((m) => m.slice(0, 3));

// `\bnet\b` so "İnternet Abonelikleri" is NOT mistaken for a balance column.
const BALANCE_HINTS = /bakiye|devir|kalan|toplam|\bnet\b|eldeki|ay ba[sş]|birikim/i;

// A concrete income SOURCE overrides BALANCE_HINTS ("Net Maaş" is salary); "Toplam Gelir" is a sum and must stay skipped or the month counts twice.
const FLOW_SOURCE_HINTS = /maa[sş]|[üu]cret|prim|ikramiye|mesai|burs|har[çc]l[ıi]k|kira geliri/i;

/** Balance and running-total columns are excluded by default and offered back in the wizard. */
export function isBalanceLikeColumn(label: string): boolean {
  return BALANCE_HINTS.test(label) && !FLOW_SOURCE_HINTS.test(label);
}
/**
 * Whether a column stays out of the import. The owner's choice is by label and
 * holds in every sheet; without one, the column's own sheet decides. A default
 * applied by label leaked across years: the owner's 2021 sheet keeps a running
 * balance under "Maaş", and excluding that label dropped every later salary.
 */
export function isColumnExcluded(column: Pick<ParsedColumn, "label" | "balanceLike">, excluded: ReadonlySet<string>, included: ReadonlySet<string>): boolean {
  return excluded.has(column.label) || (column.balanceLike && !included.has(column.label));
}
const OPENING_HINTS = /ay ba[sş]|eldeki|devir|a[çc][ıi]l[ıi][sş]/i;
const INCOME_HINTS = /maa[sş]|gelir|prim|kira geliri|burs|ek gelir/i;
const INVESTMENT_HINTS = /yat[ıi]r[ıi]m/i;

/**
 * Pull a trailing payment day (or a range → its deadline) off a column header:
 *   "Elektrik 06"        → { label: "Elektrik", dueDay: 6 }
 *   "Kira 05-15"         → { label: "Kira", dueDay: 15 }
 *   "Abonelik (15-20)"   → { label: "Abonelik", dueDay: 20 }
 *   "Ev Kredisi"         → unchanged, dueDay null
 * Conservative: only fires when the number is a valid day (1–31) AND the
 * remaining label still contains a letter, so a label that merely ends in a
 * number is never mangled.
 */
export function extractDueDay(label: string): { label: string; dueDay: number | null } {
  const trimmed = label.trim();
  const hasLetter = (s: string) => /[a-zçğıöşü]/i.test(s);
  // range "05-15" / "(15-20)" → the later day is the deadline
  let m = /^(.+?)\s+\(?(\d{1,2})\s*[-–]\s*(\d{1,2})\)?$/.exec(trimmed);
  if (m) {
    const [a, b] = [Number(m[2]), Number(m[3])];
    if (a >= 1 && a <= 31 && b >= 1 && b <= 31 && hasLetter(m[1]!)) return { label: m[1]!.trim(), dueDay: Math.max(a, b) };
  }
  // single trailing day, optionally parenthesised
  m = /^(.+?)\s+\(?(\d{1,2})\)?$/.exec(trimmed);
  if (m) {
    const day = Number(m[2]);
    if (day >= 1 && day <= 31 && hasLetter(m[1]!)) return { label: m[1]!.trim(), dueDay: day };
  }
  return { label: trimmed, dueDay: null };
}


// The sheet's own balance formula says which columns are income or expense better than their headings do.

/** Grid column index (0-based) for a spreadsheet column letter: "A" → 0. */
function columnLetterIndex(letters: string): number {
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

/** A cell reference at `start` ("B12", "$B$12"), or null. */
function readCellReference(formula: string, start: number): { letters: string; end: number } | null {
  let at = start;
  if (formula[at] === "$") at += 1;
  const lettersFrom = at;
  while (at < formula.length && at - lettersFrom < 3 && /[A-Z]/.test(formula[at] ?? "")) at += 1;
  if (at === lettersFrom) return null;
  const letters = formula.slice(lettersFrom, at);
  if (formula[at] === "$") at += 1;
  const digitsFrom = at;
  while (at < formula.length && /\d/.test(formula[at] ?? "")) at += 1;
  if (at === digitsFrom) return null;
  return { letters, end: at };
}

/** One reference or range ("B2", "B2:L2") → the column letters it covers. */
function readReference(formula: string, start: number): { letters: string[]; end: number } | null {
  // "'Gelir-Gider 2025'!M13" points at another sheet, where the same letter is
  // a different column. Only this sheet's own columns can be classified.
  if (formula[start - 1] === "!") return null;
  const first = readCellReference(formula, start);
  if (!first) return null;
  const second = formula[first.end] === ":" ? readCellReference(formula, first.end + 1) : null;
  if (!second) return { letters: [first.letters], end: first.end };
  const from = columnLetterIndex(first.letters);
  const to = columnLetterIndex(second.letters);
  const span: string[] = [];
  for (let index = from; index <= to; index += 1) span.push(String(index));
  return { letters: span, end: second.end };
}

/**
 * Which columns a formula adds and which it subtracts, by grid column index.
 *
 * A single left-to-right pass carrying the sign of the group it is inside, so
 * "(J2+K2)-(B2+C2)" subtracts B and C rather than only C, and "N2-SUM(B2:L2)"
 * subtracts all eleven. A column named twice takes the sign of its LAST
 * mention: `IF(ISBLANK(J2),"",…)` names J in the condition before the
 * arithmetic does, and the arithmetic is what counts.
 */
export function formulaColumnSigns(formula: string): Map<number, 1 | -1> {
  const signs = new Map<number, 1 | -1>();
  const groups: (1 | -1)[] = [];
  let group: 1 | -1 = 1;
  let pending: 1 | -1 = 1;
  let index = 0;
  while (index < formula.length) {
    const char = formula[index]!;
    if (char === '"') {
      const close = formula.indexOf('"', index + 1);
      index = close < 0 ? formula.length : close + 1;
      continue;
    }
    if (char === "+" || char === ",") { pending = 1; index += 1; continue; }
    if (char === "-") { pending = -1; index += 1; continue; }
    if (char === "(") { groups.push(group); group = (group * pending) as 1 | -1; pending = 1; index += 1; continue; }
    if (char === ")") { group = groups.pop() ?? 1; pending = 1; index += 1; continue; }
    const reference = readReference(formula, index);
    if (!reference) { index += 1; continue; }
    const sign = (group * pending) as 1 | -1;
    for (const letters of reference.letters) {
      signs.set(/^\d+$/.test(letters) ? Number(letters) : columnLetterIndex(letters), sign);
    }
    index = reference.end;
  }
  return signs;
}

/**
 * The roles a sheet's balance column assigns to the columns beside it, by
 * HEADER index, or null when no formula speaks for enough of the sheet.
 *
 * Every row is read and the widest formula wins, because a workbook kept by
 * hand grows: the file this was measured against starts its 2022 balance line
 * over fourteen columns and ends it over sixteen, having taken up rent and a
 * conscription payment along the way. The widest reading is the one that keeps
 * a column the owner ever counted.
 *
 * The threshold is the guard: a workbook whose balance line reads
 * "opening + income − total expenses" names three columns out of twelve, and
 * treating the nine it does not name as excluded would throw the whole
 * breakdown away. Half the named columns is the bar for letting a formula
 * overrule the headings.
 */
function balanceFormulaRoles(rows: RawCell[][], header: string[]): Map<number, 1 | -1> | null {
  const named = header.reduce((count, label) => count + (label === "" ? 0 : 1), 0);
  let best: Map<number, 1 | -1> | null = null;
  for (const row of rows) {
    for (const cell of row) {
      if (!cell?.f) continue;
      const roles = new Map<number, 1 | -1>();
      for (const [column, sign] of formulaColumnSigns(cell.f)) {
        // header[0] is grid column B, so a grid index becomes a header index.
        const index = column - 1;
        if (index >= 0 && index < header.length && header[index] !== "") roles.set(index, sign);
      }
      if (roles.size > (best?.size ?? 0)) best = roles;
    }
  }
  return best != null && best.size * 2 >= named ? best : null;
}

/** "Ocak 2025" | "Oca 25" | "2025-01" | "01.2025" | Date → "2025-01" | null */
export function parseMonthLabel(value: unknown): MonthKey | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}`;
  }
  const s = String(value ?? "").trim().toLocaleLowerCase("tr-TR");
  if (s === "") return null;
  let m = /^(\d{4})[-/.](\d{1,2})$/.exec(s);
  if (m?.[1] && m[2] && Number(m[2]) >= 1 && Number(m[2]) <= 12) return `${m[1]}-${String(Number(m[2])).padStart(2, "0")}`;
  m = /^(\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m?.[1] && m[2] && Number(m[1]) >= 1 && Number(m[1]) <= 12) return `${m[2]}-${String(Number(m[1])).padStart(2, "0")}`;
  // "2025 Ocak" | "Ocak 2025" | "Oca'25" — a month name with a nearby year.
  const nameMatch = /([a-zçğıöşü]{3,})/.exec(s);
  const yearMatch = /(\d{2,4})/.exec(s);
  if (nameMatch && yearMatch) {
    const name = nameMatch[1]!;
    const raw = yearMatch[1]!;
    let idx = MONTH_NAMES.indexOf(name);
    if (idx < 0) idx = MONTH_ABBR.indexOf(name.slice(0, 3));
    if (idx >= 0) {
      const year = Number(raw.length === 2 ? `20${raw}` : raw);
      return `${year}-${String(idx + 1).padStart(2, "0")}`;
    }
  }
  return null;
}

/** Spreadsheet cell → minor units. Accepts numbers and TR/EN formatted text. */
export function parseSheetAmount(value: unknown): Minor | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const minor = roundHalfAwayFromZero(value * 100);
    return isSupportedMinorAmount(minor) ? minor : null;
  }
  const s = String(value ?? "").replace(/[₺\s]/g, "");
  if (s === "" || s === "-") return null;
  // TR "1.234,56" or EN "1,234.56" or plain "1234.56"
  const trLike = /^-?\d{1,3}(\.\d{3})*(,\d{1,2})?$|^-?\d+(,\d{1,2})?$/.test(s);
  const normalized = trLike ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  const num = Number(normalized);
  const minor = Number.isFinite(num) ? roundHalfAwayFromZero(num * 100) : Number.NaN;
  return isSupportedMinorAmount(minor) ? minor : null;
}

/**
 * Split a stored formula into signed literal parts, e.g. "500+300+700" →
 * [50000, 30000, 70000]. Stored xlsx formulas are locale-independent (decimal
 * dot), so we parse with dots. Returns null if the formula references any cell,
 * calls a function, or is otherwise not a pure literal sum — in that case the
 * caller keeps the single computed value (still faithful to the total).
 */
export function parseFormulaLiterals(formula: string): Minor[] | null {
  const compact = formula.replace(/\s/g, "").replace(/^=/, "");
  if (!/^[+-]?\d+(\.\d+)?([+-]\d+(\.\d+)?)+$/.test(compact)) return null; // needs 2+ terms, digits/dots only
  const minors = compact.match(/[+-]?\d+(?:\.\d+)?/g)!.map((t) => roundHalfAwayFromZero(Number(t) * 100));
  return minors.every((minor) => isSupportedMinorAmount(minor)) ? minors : null;
}

function commentText(c?: { t?: string }[]): string | null {
  if (!c || c.length === 0) return null;
  const text = c.map((x) => x?.t ?? "").join("\n").trim();
  return text === "" ? null : text;
}

/** "Ocak Kira Geliri 12.000" → { label: "Ocak Kira Geliri", amountMinor: 1200000 }. */
function parseCommentParts(comment: string): { label: string; amountMinor: Minor | null }[] {
  return comment
    .split(/[\n;]+/)
    .map((l) => l.trim())
    .filter((line) => line !== "" && !sectionBannerLabel(line))
    .map((line) => {
      const m = /^(.*\S)[\s:=]+([₺]?\s*-?\d[\d.,]*)\s*(?:tl|₺)?$/i.exec(line);
      const label = m?.[1];
      const amount = m?.[2] ? parseSheetAmount(m[2]) : null;
      return amount != null && label ? { label: label.trim(), amountMinor: amount } : { label: line, amountMinor: null };
    });
}

function toCellData(cell: RawCell | undefined): CellData {
  const comment = commentText(cell?.c);
  return {
    valueMinor: parseSheetAmount(cell?.v),
    formulaParts: cell?.f ? parseFormulaLiterals(cell.f) : null,
    comment,
    commentParts: comment ? parseCommentParts(comment) : null,
  };
}

function transpose(grid: RawCell[][]): RawCell[][] {
  const cols = Math.max(0, ...grid.map((r) => r.length));
  return Array.from({ length: cols }, (_, c) => grid.map((r) => r[c] ?? { v: null }));
}

function rowIsBlank(row: RawCell[]): boolean {
  return row.every((cell) => cell?.v == null || String(cell.v).trim() === "");
}

/**
 * Parse one sheet's raw grid into a month × category block. Months may be down
 * the first column or across the header row; the block is the *contiguous* run
 * of month rows starting at the first one (so a trailing summary table below a
 * blank row is excluded), with the header taken from the row just above it.
 */
export function parseSheet(grid: RawCell[][], sheetName: string): ParsedSheet | UnparsedSheet {
  const fail = (reason: string): UnparsedSheet => ({ sheetName, reason });
  // An "Yatırım" sheet holds holdings and quantities, not ledger rows; parsed as one it inflates the month count.
  if (/^\s*yat[ıi]r[ıi]m/i.test(sheetName)) return fail(tr.importer.reasonInvestmentSheet);
  if (grid.length < 2) return fail(tr.importer.reasonTooSmall);

  const firstColMonths = grid.filter((r) => parseMonthLabel(r[0]?.v) != null).length;
  const firstRowMonths = grid[0]!.filter((c) => parseMonthLabel(c?.v) != null).length;
  const normalized = firstRowMonths > firstColMonths ? transpose(grid) : grid;

  const firstMonthRow = normalized.findIndex((r) => parseMonthLabel(r[0]?.v) != null);
  if (firstMonthRow < 1) return fail(tr.importer.reasonNoMonths); // need a header row above

  // Contiguous month block: stop at the first blank / non-month row.
  let endRow = firstMonthRow;
  while (endRow < normalized.length) {
    const row = normalized[endRow];
    if (!row || rowIsBlank(row) || parseMonthLabel(row[0]?.v) == null) break;
    endRow++;
  }
  const body = normalized.slice(firstMonthRow, endRow);
  const headerRow = normalized[firstMonthRow - 1]!;
  const header = headerRow.slice(1).map((c) => String(c?.v ?? "").trim());
  if (body.length === 0 || header.every((h) => h === "")) return fail(tr.importer.reasonNoColumns);

  // The block stopped at the first row that is not a month, so every row in it is one.
  const months = body.map((r) => parseMonthLabel(r[0]?.v)!);
  const firstMonth = months[0]!;

  // Every named column is kept with its own classification; balance and total columns are excluded by default, not dropped.
  const keepIdx: number[] = [];
  let openingColIdx = -1;
  header.forEach((label, i) => {
    if (label === "") return;
    keepIdx.push(i);
    if (isBalanceLikeColumn(label) && openingColIdx < 0 && OPENING_HINTS.test(label)) openingColIdx = i;
  });

  // Column letters only mean anything in the sheet's own orientation.
  const roles = normalized === grid ? balanceFormulaRoles(body, header) : null;
  const columns: ParsedColumn[] = keepIdx.map((i) => {
    const { label: heading, dueDay } = extractDueDay(header[i]!);
    const label = clampToInputLimit(heading, "text");
    const role = roles?.get(i);
    return {
      label,
      kindGuess: role == null ? (INCOME_HINTS.test(label) ? "income" : "expense") : role > 0 ? "income" : "expense",
      isInvestment: INVESTMENT_HINTS.test(label),
      // A column the balance line leaves out of its arithmetic is excluded by default, like a running total.
      balanceLike: isBalanceLikeColumn(header[i]!) || (roles != null && role == null),
      dueDay,
    };
  });
  // One list, one rule: whatever is excluded by default is what the wizard
  // offers back, however the exclusion was decided.
  const skippedColumns = columns.filter((column) => column.balanceLike).map((column) => column.label);
  const cells: CellData[][] = body.map((r) => keepIdx.map((i) => toCellData(r[i + 1])));

  const openingColumn = openingColIdx < 0 ? null : extractDueDay(header[openingColIdx]!).label;
  // Every column with a figure in the first month, not just balance-like ones: the list must not depend on the heading rule it corrects.
  const openingCandidates: ParsedSheet["openingCandidates"] = [];
  keepIdx.forEach((index, position) => {
    const label = columns[position]!.label;
    const minor = parseSheetAmount(body[0]?.[index + 1]?.v);
    if (minor != null) openingCandidates.push({ label, month: firstMonth, minor });
  });

  return {
    sheetName,
    year: yearOf(firstMonth),
    months,
    columns,
    cells,
    skippedColumns,
    openingColumn,
    openingCandidates,
  };
}

interface ImportItem {
  amountMinor: Minor;
  note: string | null;
  /** true = one opaque monthly total; false = a real itemized part. */
  isAggregate: boolean;
}
interface CellPlan {
  items: ImportItem[];
  /** Comment to attach to the (month, category) cell, if it wasn't itemized. */
  cellNote: string | null;
}

/**
 * Decide how one cell becomes ledger rows: split a literal formula and/or a
 * labeled comment into itemized line items, else keep one aggregate total and
 * park any comment on the cell note. Returns null for empty/zero cells.
 */
export function planImportCell(cell: CellData): CellPlan | null {
  const value = cell.valueMinor;
  if (value == null || value === 0) return null;
  const fp = cell.formulaParts;
  const cp = cell.commentParts;
  const labeled = cp && cp.every((p) => p.amountMinor != null) ? cp : null;
  // SheetJS gives us both the calculated cell value and the formula. Never
  // let a stale/malformed cached value turn a formula breakdown into ledger
  // rows whose sum differs from the spreadsheet cell. A safe total also avoids
  // comparing an imprecise number when a hostile formula contains many large
  // terms.
  const formulaTotal = fp?.reduce<number | null>((sum, amount) => {
    if (sum == null) return null;
    const next = sum + amount;
    return isSupportedMinorAmount(next) ? next : null;
  }, 0);
  const formulaReconciles = formulaTotal != null && formulaTotal === value;

  // 1) literal formula → its parts, fed by the comment
  if (formulaReconciles && fp) return itemizedFormula(fp, cp ?? [], cell.comment);
  // 3) labeled comment amounts that reconcile to the value → labeled items
  if (labeled && labeled.length > 0 && labeled.reduce((s, p) => s + p.amountMinor!, 0) === value) {
    return { items: labeled.map((p) => ({ amountMinor: p.amountMinor!, note: clampToInputLimit(p.label, "note"), isAggregate: false })), cellNote: null };
  }
  // 4) one opaque monthly total: the comment is that amount's own note
  return { items: [{ amountMinor: value, note: cell.comment ? commentWithout(cell.comment, () => false) : null, isAggregate: true }], cellNote: null };
}

const commentLineKey = (line: { label: string; amountMinor: Minor | null }) => `${line.amountMinor}|${line.label}`;

/**
 * Each comment line feeds the part holding its amount; an amount-less comment of
 * the same length labels the parts in order. Only what no part took stays on the cell.
 */
function itemizedFormula(parts: readonly Minor[], lines: NonNullable<CellData["commentParts"]>, comment: string | null): CellPlan {
  if (lines.length === parts.length && lines.every((line) => line.amountMinor == null)) {
    return { items: parts.map((amountMinor, i) => ({ amountMinor, note: clampToInputLimit(lines[i]!.label, "note"), isAggregate: false })), cellNote: null };
  }
  const items: ImportItem[] = parts.map((amountMinor) => ({ amountMinor, note: null, isAggregate: false }));
  const fed = new Map<string, number>();
  for (const line of lines) {
    const item = items.find((candidate) => candidate.note == null && candidate.amountMinor === line.amountMinor);
    if (!item) continue;
    item.note = clampToInputLimit(line.label, "note");
    const key = commentLineKey(line);
    fed.set(key, (fed.get(key) ?? 0) + 1);
  }
  const wasFed = (line: string) => {
    const parsed = parseCommentParts(line);
    if (parsed.length === 0 || parsed.some((part) => !fed.get(commentLineKey(part)))) return false;
    for (const part of parsed) fed.set(commentLineKey(part), fed.get(commentLineKey(part))! - 1);
    return true;
  };
  return { items, cellNote: comment ? commentWithout(comment, wasFed) : null };
}

/**
 * A comment less the lines `drop` claims and the section banners left with
 * nothing under them, cut to fit a note. `drop` is told which section it is in.
 */
function commentWithout(comment: string, drop: (line: string, section: string) => boolean): string | null {
  const kept: string[] = [];
  let section = "";
  for (const raw of comment.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "") continue;
    const banner = sectionBannerLabel(line);
    if (banner) section = banner;
    if (banner || !drop(line, section)) kept.push(line);
  }
  const text = kept.filter((line, i) => !sectionBannerLabel(line) || (kept[i + 1] != null && !sectionBannerLabel(kept[i + 1]!))).join("\n");
  return text === "" ? null : clampToInputLimit(text, "note");
}

/**
 * What a comment says beyond the instalment plans rebuilt from it. Those lines
 * are rows with their own card and number; repeating them on the cell pushed
 * the note past its limit and the cloud refused it. An informational card
 * became no plan, so its lines stay; `planned` keeps a line no plan by its name
 * exists for, where the informational cards are no longer known.
 */
export function commentBeyondInstalments(
  comment: string,
  informationalCards: readonly string[] = [],
  planned: (name: string) => boolean = () => true,
): string | null {
  const informational = new Set(informationalCards.map((name) => name.toLocaleLowerCase("tr-TR")));
  return commentWithout(comment, (line, section) => {
    const card = section.replace(/ℹ️|ℹ/g, "").trim().toLocaleLowerCase("tr-TR");
    const notes = parseInstallmentComment(line);
    return card !== "" && !informational.has(card) && notes.length > 0 && notes.every((note) => planned(note.name));
  });
}

// --- installment comment parsing -------------------------------------------
// A "…Taksitli…" column can store each month's active card installments in the
// cell COMMENT, grouped by card under a banner line and one line per item:
// "<name>   <monthly amount>   <paid>/<total>". Two banner styles occur — an
// "═══ Card ═══" box and a "----- Card -----" rule — and the paid/total may be
// parenthesised "(6/9)". We reconstruct real installment plans from these so
// they schedule themselves instead of landing as one opaque monthly total.

/** One installment line recovered from a card-grouped comment. */
interface InstallmentNote {
  /** Card / bank section it sits under (becomes a payment source). "" if none. */
  card: string;
  /** Item label. */
  name: string;
  /** Per-installment (monthly) amount in minor units, always positive. */
  monthlyMinor: Minor;
  /** This month's installment number (1-based) and the plan's total count. */
  paidNo: number;
  total: number;
}

const SECTION_BORDER_CHARS = new Set("═=-–—_*·•");

/** Linear-time: one overlapping regexp took seconds on a 20k-character comment. */
function sectionBannerLabel(line: string): string | null {
  let start = 0;
  while (start < line.length && SECTION_BORDER_CHARS.has(line[start]!)) start += 1;
  if (start < 2) return null;

  let end = line.length;
  while (end > start && SECTION_BORDER_CHARS.has(line[end - 1]!)) end -= 1;
  if (line.length - end < 2) return null;

  const label = line.slice(start, end).trim();
  return label === "" ? null : label;
}
interface InstallmentTail {
  paidNo: number;
  total: number;
  index: number;
}

function skipWhitespaceBack(line: string, from: number): number {
  let index = from;
  while (index > 0 && line[index - 1]!.trim() === "") index -= 1;
  return index;
}

function readOneToThreeDigitsBack(line: string, from: number): { start: number; value: number } | null {
  let start = from;
  while (start > 0 && start > from - 3 && /\d/.test(line[start - 1]!)) start -= 1;
  if (start === from || (start > 0 && /\d/.test(line[start - 1] ?? ""))) return null;
  return { start, value: Number(line.slice(start, from)) };
}

/** Parse a trailing `paid/total` marker in one backwards pass. */
function installmentTail(line: string): InstallmentTail | null {
  let end = skipWhitespaceBack(line, line.length);
  if (line[end - 1] === ".") end = skipWhitespaceBack(line, end - 1);

  const parenthesized = line[end - 1] === ")";
  if (parenthesized) end = skipWhitespaceBack(line, end - 1);

  const total = readOneToThreeDigitsBack(line, end);
  if (!total) return null;
  let cursor = skipWhitespaceBack(line, total.start);
  if (line[cursor - 1] !== "/") return null;
  cursor = skipWhitespaceBack(line, cursor - 1);

  const paid = readOneToThreeDigitsBack(line, cursor);
  if (!paid) return null;
  cursor = skipWhitespaceBack(line, paid.start);
  if (parenthesized) {
    if (line[cursor - 1] !== "(") return null;
    cursor -= 1;
  } else if (line[cursor - 1] === "(") {
    return null;
  }

  return { paidNo: paid.value, total: total.value, index: cursor };
}

/** Split a card-grouped instalment comment into lines. Anchored-tail match, not one greedy regex: that caused catastrophic ReDoS. */
export function parseInstallmentComment(comment: string): InstallmentNote[] {
  const notes: InstallmentNote[] = [];
  let card = "";
  for (const raw of comment.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "") continue;
    const section = sectionBannerLabel(line);
    if (section) {
      card = section.replace(/ℹ️|ℹ/g, "").trim();
      continue;
    }
    const tail = installmentTail(line);
    if (!tail) continue;
    const { paidNo, total } = tail;
    if (total < 1 || total > MAX_INSTALLMENT_COUNT || paidNo < 1 || paidNo > total) continue;
    // Everything before the "n/m": "<name>  <amount>" — amount is the last token.
    const parts = line.slice(0, tail.index).trim().split(/\s+/);
    if (parts.length < 2) continue;
    const amount = parseSheetAmount(parts.at(-1));
    if (amount == null || amount <= 0) continue; // skip refunds/negatives + unparseable
    const name = clampToInputLimit(parts.slice(0, -1).join(" "), "text");
    notes.push({ card, name, monthlyMinor: amount, paidNo, total });
  }
  return notes;
}

/** A deduplicated installment plan ready to materialize (card → payment source,
 *  columnLabel → the ledger category it belongs under). */
interface ImportInstallmentPlanSpec {
  card: string;
  name: string;
  monthlyMinor: Minor;
  total: number;
  startMonth: MonthKey;
  columnLabel: string;
}

/**
 * Reconstruct the distinct instalment plans across a workbook's comments, pure.
 * Deduped by SCHEDULE alone (monthly amount, count, start month), never by name:
 * a hand-kept workbook renames the same plan between sheets and a name key counted it twice.
 * Two lines of one schedule in one cell are two purchases.
 * The longest name wins; cards flagged informational, excluded columns and unselected years are skipped.
 */
export function collectInstallmentPlans(
  sheets: ParsedSheet[],
  opts: { excludedLabels?: string[]; includedLabels?: string[]; informationalCards?: string[]; yearAllowed?: (y: number) => boolean } = {},
): ImportInstallmentPlanSpec[] {
  const excluded = new Set(opts.excludedLabels ?? []);
  const included = new Set(opts.includedLabels ?? []);
  const informational = new Set((opts.informationalCards ?? []).map((n) => n.toLocaleLowerCase("tr-TR")));
  const allow = opts.yearAllowed ?? (() => true);
  const byKey = new Map<string, ImportInstallmentPlanSpec>();
  for (const sheet of sheets) {
    sheet.columns.forEach((col, index) => {
      // The comment is the evidence; the heading decides nothing.
      if (isColumnExcluded(col, excluded, included)) return;
      for (const [r, month] of sheet.months.entries()) {
        if (!allow(yearOf(month))) continue;
        const comment = sheet.cells[r]?.[index]?.comment;
        if (!comment) continue;
        // One cell naming the same schedule twice holds two purchases; the nth of
        // them is the nth in every other month's cell.
        const inCell = new Map<string, number>();
        for (const note of parseInstallmentComment(comment)) {
          if (!note.card || informational.has(note.card.toLocaleLowerCase("tr-TR"))) continue;
          const startMonth = addMonthsToKey(month, -(note.paidNo - 1));
          const schedule = `${note.monthlyMinor}|${note.total}|${startMonth}`;
          const nth = inCell.get(schedule) ?? 0;
          inCell.set(schedule, nth + 1);
          const key = `${schedule}|${nth}`;
          const seen = byKey.get(key);
          if (!seen) {
            byKey.set(key, { card: note.card, name: note.name, monthlyMinor: note.monthlyMinor, total: note.total, startMonth, columnLabel: col.label });
          } else if (note.name.length > seen.name.length) {
            seen.name = note.name;
          }
        }
      }
    });
  }
  return [...byKey.values()];
}

/** Convert a SheetJS worksheet into a dense grid of RawCells over its range. */
function worksheetToRawGrid(ws: XLSXTypes.WorkSheet, xlsx: XlsxModule): RawCell[][] {
  const ref = ws["!ref"];
  if (!ref) return [];
  const range = xlsx.utils.decode_range(ref);
  const grid: RawCell[][] = [];
  // From row 1 / column A rather than from the used range's own origin: a
  // formula says "B2", and only a grid that starts where the sheet starts can
  // say which column that is.
  for (let r = 0; r <= range.e.r; r++) {
    const row: RawCell[] = [];
    for (let col = 0; col <= range.e.c; col++) {
      const cell = ws[xlsx.utils.encode_cell({ r, c: col })] as
        | { v?: unknown; f?: string; c?: { t?: string }[] }
        | undefined;
      if (
        (typeof cell?.v === "string" && cell.v.length > MAX_CELL_TEXT_LENGTH) ||
        (cell?.f && cell.f.length > MAX_CELL_TEXT_LENGTH) ||
        cell?.c?.some((comment) => (comment.t?.length ?? 0) > MAX_CELL_TEXT_LENGTH)
      ) {
        throw new UserFacingError(tr.importer.workbookTooComplex);
      }
      row.push(cell ? { v: cell.v ?? null, f: cell.f, c: cell.c } : { v: null });
    }
    grid.push(row);
  }
  return grid;
}

/** Parse every sheet in a workbook; unparseable sheets are reported, not dropped. */
export function parseWorkbook(wb: XLSXTypes.WorkBook, xlsx: XlsxModule): ParsedWorkbook {
  if (wb.SheetNames.length > MAX_WORKBOOK_SHEETS) throw new UserFacingError(tr.importer.workbookTooComplex);
  const sheets: ParsedSheet[] = [];
  const unparsed: UnparsedSheet[] = [];
  const informational = new Set<string>();
  const records: WorkbookRecords = { subscriptions: [], investments: [], problems: [] };
  let totalCells = 0;
  for (const name of wb.SheetNames) {
    const worksheet = wb.Sheets[name];
    if (!worksheet) throw new UserFacingError(tr.importer.workbookTooComplex);
    const ref = worksheet["!fullref"] ?? worksheet["!ref"];
    if (ref) {
      const range = xlsx.utils.decode_range(ref);
      const rows = range.e.r - range.s.r + 1;
      const columns = range.e.c - range.s.c + 1;
      totalCells += rows * columns;
      if (
        rows > MAX_WORKBOOK_ROWS_PER_SHEET ||
        columns > MAX_WORKBOOK_COLUMNS_PER_SHEET ||
        totalCells > MAX_WORKBOOK_CELLS
      ) {
        throw new UserFacingError(tr.importer.workbookTooComplex);
      }
    }
    const grid = worksheetToRawGrid(worksheet, xlsx);
    if (readRecords(name, grid, records)) continue;
    for (const row of grid) {
      for (const cell of row) {
        const s = typeof cell?.v === "string" ? cell.v : "";
        if (s.includes("ℹ")) {
          const label = s.replace(/ℹ️|ℹ/g, "").trim();
          if (label) informational.add(label);
        }
      }
    }
    const result = parseSheet(grid, name);
    if ("year" in result) sheets.push(result);
    else unparsed.push(result);
  }
  return { sheets, unparsed, informationalCards: [...informational], records };
}

/**
 * Helix's own record sheets, recognised by name AND headings, so an owner's own
 * "Yatırım" sheet of holdings is still refused rather than misread.
 */
function readRecords(name: string, grid: RawCell[][], into: WorkbookRecords): boolean {
  const title = name.trim();
  if (title !== WORKBOOK_SHEETS.subscriptions && title !== WORKBOOK_SHEETS.investments) return false;
  const text = grid.map((row) => row.map(recordCellText));
  if (title === WORKBOOK_SHEETS.subscriptions) {
    const sheet = readSubscriptionSheet(text);
    if (sheet) {
      into.subscriptions.push(...sheet.records);
      into.problems.push(...sheet.problems);
    }
    return sheet != null;
  }
  const sheet = readInvestmentSheet(text);
  if (sheet) {
    into.investments.push(...sheet.records);
    into.problems.push(...sheet.problems);
  }
  return sheet != null;
}

/** A cell as the record readers take it: a spreadsheet's own date as its local day, anything else as written. */
function recordCellText(cell: RawCell | undefined): string {
  const value = cell?.v;
  if (value instanceof Date) return todayISO(value);
  return value == null ? "" : String(value);
}

/**
 * Inspect ZIP central-directory sizes before SheetJS inflates OOXML/ODS data.
 * This blocks tiny compressed files that claim hundreds of MB of XML. Legacy
 * binary XLS and CSV are not ZIP containers and continue to the normal parser.
 */
export function validateWorkbookContainer(data: Uint8Array): void {
  if (data.byteLength > MAX_WORKBOOK_BYTES) throw new UserFacingError(tr.importer.fileTooLarge);
  if (data.byteLength < 4) return;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (view.getUint32(0, true) !== 0x04034b50 && view.getUint32(0, true) !== 0x06054b50) return;

  const searchStart = Math.max(0, data.byteLength - 65_557);
  let eocd = -1;
  for (let offset = data.byteLength - 22; offset >= searchStart; offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw new UserFacingError(tr.importer.workbookTooComplex);
  const entryCount = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (
    entryCount > MAX_ZIP_ENTRIES ||
    centralOffset + centralSize > eocd ||
    centralOffset + centralSize > data.byteLength
  ) {
    throw new UserFacingError(tr.importer.workbookTooComplex);
  }

  let offset = centralOffset;
  let totalUncompressed = 0;
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > data.byteLength || view.getUint32(offset, true) !== 0x02014b50) {
      throw new UserFacingError(tr.importer.workbookTooComplex);
    }
    const compressed = view.getUint32(offset + 20, true);
    const uncompressed = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    totalUncompressed += uncompressed;
    const ratio = compressed === 0 ? (uncompressed === 0 ? 1 : Number.POSITIVE_INFINITY) : uncompressed / compressed;
    if (
      uncompressed > MAX_ZIP_ENTRY_BYTES ||
      totalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES ||
      ratio > MAX_ZIP_RATIO
    ) {
      throw new UserFacingError(tr.importer.workbookTooComplex);
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  if (offset !== centralOffset + centralSize) throw new UserFacingError(tr.importer.workbookTooComplex);
}

/** Decode uploaded bytes on demand; the heavy XLSX module is not in startup JS. */
export async function parseWorkbookBytes(data: Uint8Array): Promise<ParsedWorkbook> {
  validateWorkbookContainer(data);
  const xlsx = await import("xlsx");
  const workbook = xlsx.read(data, {
    type: "array",
    cellDates: true,
    cellFormula: true,
    sheetStubs: true,
    sheetRows: MAX_WORKBOOK_ROWS_PER_SHEET + 1,
  });
  return parseWorkbook(workbook, xlsx);
}
