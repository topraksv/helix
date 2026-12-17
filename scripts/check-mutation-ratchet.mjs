// Fails when a mutated file detects fewer mutants than recorded, or has no recorded score; `--record` adopts the last run by hand.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const REPORT = "reports/mutation/mutation.json";
const BASELINE = "mutation-baseline.json";

// Stryker counts a timeout as detected and timeouts vary with load, so a score drifts without code changing; record with `--timeoutMS 60000` (.claude/rules/mutation-gate.md).
const TOLERANCE = 0.5;

// A compile or runtime error is not a mutant the tests could have detected.
const COUNTED = { Killed: "killed", Timeout: "timeout", Survived: "survived", NoCoverage: "noCoverage" };

function countsOf(mutants) {
  const counts = { killed: 0, timeout: 0, survived: 0, noCoverage: 0 };
  for (const { status } of mutants) if (status in COUNTED) counts[COUNTED[status]] += 1;
  return counts;
}

/** Stryker's own definition: detected over everything that could be detected. */
export function scoreOf(mutants) {
  const { killed, timeout, survived, noCoverage } = countsOf(mutants);
  const valid = killed + timeout + survived + noCoverage;
  return valid === 0 ? 100 : Number((((killed + timeout) / valid) * 100).toFixed(2));
}

export function scoresFromReport(report) {
  return Object.fromEntries(Object.entries(report.files ?? {}).map(([file, entry]) => [file, scoreOf(entry.mutants ?? [])]));
}

/**
 * The entries `--record` writes: the counts behind each score, so a number can
 * be re-derived, and the tree it was measured on, per file, because a run
 * covers only its scope and one stamp for the document would claim the rest.
 * `cost` is the test runs the file's mutants took and `ms` the time they took;
 * `weigherOf` deals the CI shards by them.
 */
export function recordedFrom(report, measuredOn, measuredDate) {
  return Object.fromEntries(Object.entries(report.files ?? {}).map(([file, entry]) => {
    const mutants = entry.mutants ?? [];
    const cost = mutants.reduce((sum, mutant) => sum + (mutant.testsCompleted ?? 0), 0);
    const ms = Math.round(mutants.reduce((sum, mutant) => sum + (mutant.duration ?? 0), 0));
    return [file, { score: scoreOf(mutants), ...countsOf(mutants), cost, ms, measuredOn, measuredDate }];
  }));
}

/**
 * What a file costs one runner, in the milliseconds its mutants took when its
 * floor was last recorded. Test runs (`cost`) were the weight before `ms` was
 * recorded, and they predicted time badly: one wide Helix push dealt six equal
 * shards by them, which ran 1000 to 2645 s, because a test run costs 1 ms in
 * one file and 360 ms in another. An entry with only `cost` is converted at the
 * rate of the entries that carry both, so older floors keep their order among
 * themselves until a record replaces them. A file with neither is weighed by
 * its bytes at the rate the recorded files cost, so a new file lands near its
 * peers rather than at zero.
 */
export function weigherOf(recorded, sizeOf) {
  const size = (file) => {
    try {
      return sizeOf(file);
    } catch {
      return 0;
    }
  };
  const sum = (entries, read) => entries.reduce((total, entry) => total + read(entry), 0);
  const timed = Object.values(recorded).filter((entry) => entry?.ms > 0 && entry?.cost > 0);
  const perRun = timed.length > 0 ? sum(timed, (entry) => entry.ms) / sum(timed, (entry) => entry.cost) : 1;
  const weight = (entry) => (entry?.ms > 0 ? entry.ms : entry?.cost > 0 ? entry.cost * perRun : undefined);
  const weighed = Object.entries(recorded).filter(([file, entry]) => weight(entry) !== undefined && size(file) > 0);
  const bytes = sum(weighed, ([file]) => size(file));
  const rate = bytes > 0 ? sum(weighed, ([, entry]) => weight(entry)) / bytes : 1;
  return (file) => weight(recorded[file]) ?? size(file) * rate;
}

/**
 * The part of the scope one runner mutates, when `MUTATION_SHARD` is `k/n`.
 * Files are dealt heaviest first to the lightest shard, by `weigherOf`, known
 * to every runner from the checkout alone, so each deals the same hand and the
 * shards together are the scope.
 */
export function shardOfScope(files, spec, weightOf) {
  if (!spec) return files;
  const match = /^(\d+)\/(\d+)$/.exec(spec);
  const index = Number(match?.[1]) - 1;
  const count = Number(match?.[2]);
  if (!match || index < 0 || index >= count) throw new Error(`MUTATION_SHARD must be k/n with 1 <= k <= n, got "${spec}".`);
  const shards = Array.from({ length: count }, () => ({ files: [], weight: 0 }));
  for (const file of [...files].sort((a, b) => weightOf(b) - weightOf(a) || a.localeCompare(b))) {
    const lightest = shards.reduce((best, shard) => (shard.weight < best.weight ? shard : best));
    lightest.files.push(file);
    lightest.weight += weightOf(file);
  }
  return shards[index].files.sort();
}

/** Read whole, with no existence check first (TOCTOU). */
function readBaseline() {
  try {
    return JSON.parse(readFileSync(BASELINE, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return { files: {} };
    throw error;
  }
}

export function evaluate(measured, baseline, exists = existsSync) {
  const recorded = baseline.files ?? {};
  const problems = [];
  const improvements = [];
  for (const [file, score] of Object.entries(measured)) {
    const previous = recorded[file]?.score;
    if (previous === undefined) problems.push(`UNRECORDED ${file} scored ${score.toFixed(2)}: read what survived, then \`npm run mutation:record\`.`);
    else if (score < previous - TOLERANCE) problems.push(`WORSE ${file}: ${previous.toFixed(2)} -> ${score.toFixed(2)}. Kill what now survives, or say in the commit why the file covers less.`);
    else if (score > previous + TOLERANCE) improvements.push(`${file}: ${previous.toFixed(2)} -> ${score.toFixed(2)}`);
  }
  for (const file of Object.keys(recorded)) {
    if (!exists(file)) problems.push(`STALE ${file} is recorded but gone: delete its entry.`);
  }
  return { problems, improvements };
}

if (import.meta.main) {
  if (!existsSync(REPORT)) {
    console.error(`No mutation report at ${REPORT}. Run the mutation gate first.`);
    process.exit(1);
  }
  const report = JSON.parse(readFileSync(REPORT, "utf8"));
  const baseline = readBaseline();

  if (process.argv.includes("--record")) {
    const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const entries = recordedFrom(report, head, new Date().toISOString().slice(0, 10));
    // A file deleted since takes its entry with it: the check above names it STALE.
    const merged = Object.entries({ ...baseline.files, ...entries }).filter(([file]) => existsSync(file)).sort(([a], [b]) => a.localeCompare(b));
    writeFileSync(BASELINE, `${JSON.stringify({ files: Object.fromEntries(merged) }, null, 2)}\n`);
    for (const [file, { score }] of Object.entries(entries)) {
      const before = baseline.files?.[file]?.score;
      console.log(`${score.toFixed(2).padStart(6)}  ${before === undefined ? "new" : `was ${before.toFixed(2)}`}  ${file}`);
    }
    console.log(`Recorded ${Object.keys(entries).length} file(s) into ${BASELINE}.`);
    process.exit(0);
  }

  const { problems, improvements } = evaluate(scoresFromReport(report), baseline);
  if (improvements.length > 0) {
    console.log(`Above the recorded score, record only if tests you added earned it:\n  ${improvements.join("\n  ")}`);
  }
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log(`No mutated file detects less than ${BASELINE} records.`);
}
