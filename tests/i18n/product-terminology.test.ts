import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { sourceFiles } from "../source-corpus";
import { join } from "node:path";
import { shared } from "../../src/kit/i18n/shared";
import { tr } from "../../src/i18n/tr";

function isAsciiWordCharacter(value: string | undefined): boolean {
  if (!value) return false;
  return value === "_"
    || (value >= "0" && value <= "9")
    || (value >= "A" && value <= "Z")
    || (value >= "a" && value <= "z");
}

function containsWholeReference(blob: string, group: string): boolean {
  let from = 0;
  while (from < blob.length) {
    const index = blob.indexOf(group, from);
    if (index < 0) return false;
    const next = blob[index + group.length];
    if (next !== "." && !isAsciiWordCharacter(next)) return true;
    from = index + group.length;
  }
  return false;
}

/**
 * `tr` is a 1000-key surface that nothing else references, so a string whose
 * last caller was deleted stays there forever, reads as live copy to the next
 * person editing the file, and gets translated, reviewed and shipped. Walking
 * the real object (not the file) means a rename or a restructure cannot make
 * this test quietly stop checking anything.
 */
describe("copy surface", () => {
  // An array is addressed by index, never by a literal path, so the array
  // itself is the unit that has to be reachable.
  const dottedPaths = (node: unknown, prefix: string): string[] =>
    typeof node === "object" && node !== null && !Array.isArray(node)
      ? Object.entries(node).flatMap(([key, value]) => dottedPaths(value, `${prefix}.${key}`))
      : [prefix];

  it("distinguishes a whole-group read from a member or longer identifier", () => {
    expect(containsWholeReference("const copy = { ...tr.errors };", "tr.errors")).toBe(true);
    expect(containsWholeReference("tr.errors.network", "tr.errors")).toBe(false);
    expect(containsWholeReference("tr.errorsExtra", "tr.errors")).toBe(false);
  });

  it("has no string that nothing can render", () => {
    const blob = [
      ...sourceFiles("src", { atLeast: 150 }),
      ...sourceFiles("tests", { atLeast: 90 }),
      ...sourceFiles("e2e", { atLeast: 5 }),
    ]
      .filter((file) => file !== join("src", "i18n", "tr.ts"))
      .map((file) => readFileSync(file, "utf8"))
      .join("\n");

    // A group read as a whole — `tr.computed.ops[op].title`, `{ ...tr.errors }`
    // — makes every key under it reachable without naming any of them.
    // The kit's own words serve every member, so one this app has no screen for is not dead.
    const family = new Set(dottedPaths(shared, "tr"));
    const unreachable = dottedPaths(tr, "tr").filter((path) => {
      if (family.has(path)) return false;
      if (blob.includes(path)) return false;
      for (let cut = path.lastIndexOf("."); cut > "tr".length; cut = path.lastIndexOf(".", cut - 1)) {
        if (containsWholeReference(blob, path.slice(0, cut))) return false;
      }
      return true;
    });

    expect(unreachable).toEqual([]);
  });
});
