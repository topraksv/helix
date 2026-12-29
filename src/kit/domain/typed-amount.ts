/** What a key left in an amount's field; handed back with the next key. */
export interface TypedAmount {
  /** As the phone sent it. */
  typed: string;
  /** As the field shows it. */
  text: string;
  /** The comma, or the last thousands mark, of `text` was typed as a dot, and the next key may still say which it was. */
  open: boolean;
}

/** Whether more than one character came into `held` at once: a paste, never a key. */
function brought(held: string, typed: string): boolean {
  let from = 0;
  while (from < typed.length && typed[from] === held[from]) from += 1;
  let rest = 0;
  while (rest < Math.min(typed.length, held.length) - from && typed.at(-1 - rest) === held.at(-1 - rest)) rest += 1;
  return typed.length - from - rest > 1;
}

/** What was pasted is written elsewhere's way: its last mark is the comma where one or two digits follow it. */
const pasted = (raw: string) => raw.replace(/([\d.,]+)\.(\d\d?)(?![\d.,])/g, (_, whole: string, kurus: string) => `${whole.replace(/,/g, "")},${kurus}`);

/** The text a key made and the one it was typed into: a phone's fast key comes before the text it was answered with, or before that text is drawn. */
function landed(shown: string, typed: string, last: TypedAmount | null): { now: string; before: string } {
  const late = last && typed.startsWith(last.typed) && !typed.startsWith(last.text);
  const before = last && (late || typed.slice(0, -1) === last.text) ? last.text : shown;
  // A second fast key is told from a paste by the text the phone still holds, unless that text's dot was itself read as the comma.
  const paste = brought(before, typed) && (!last || brought(last.typed, typed) || (last.text.includes(",") && !last.typed.includes(",")));
  return { now: late ? last.text + typed.slice(last.typed.length) : paste ? pasted(typed) : typed, before };
}

/**
 * The field after a key. A dot is the comma, which some keypads lack, until a third digit follows it: then it was the
 * thousands mark of "1.234". Taking that digit back, or a fourth, makes it the comma again: "34.5678" is a rate.
 * Apart from `calculator.ts`, which stays out of the web's entry.
 */
export function typeAmount(shown: string, typed: string, last: TypedAmount | null, format: (raw: string) => string): TypedAmount {
  const { now, before } = landed(shown, typed, last);
  const held = last?.open === true && last.text === before;
  const atEnd = held && (now.startsWith(before) || before.startsWith(now));
  const grouped = atEnd ? now.replace(/([1-9][\d.]*),(\d{3})$/, "$1$2") : now;
  const text = format(atEnd ? grouped.replace(/\.(\d\d|\d{4})$/, ",$1") : now);
  const open = now.endsWith(".")
    ? text !== before && text.endsWith(",")
    : grouped !== now || (atEnd && now !== before + "," && !/\.\d{4}$/.test(now) && /,\d*$/.test(text));
  return { typed, text, open };
}
