import broadConfig from "./stryker.config.mjs";
import { mutationScope } from "./scripts/check-mutation-ratchet.mjs";

/**
 * The delivery gate's mutation scope: what a push changed, dealt to the
 * runners `.github/workflows/ci.yml` holds. Only the three constants below
 * are per repository; the rest is `mutationScope` in
 * `scripts/check-mutation-ratchet.mjs`. `npm run test:mutation` mutates `stryker.config.mjs`'s
 * scope, for a local audit.
 *
 * The whole inventory on every gate was the first choice: static mutants, each
 * a whole-suite run, dominated its time. A file the push did not touch keeps
 * the score it was recorded at, and the ratchet reads every file it mutates.
 *
 * The broad break threshold is the one setting not inherited: applied to
 * whatever a push touched it was unreachable.
 */

// This repository's scope.

/**
 * What a push that changed nothing in scope mutates: the files that proved
 * the gate on its first real diff, across auth, domain and the repository.
 */
const SENTINEL_SCOPE = [
  "src/services/session-keys.ts",
  "src/domain/investments.ts",
  "src/data/repo/accounts.ts",
  "src/data/repo/categories.ts",
  "src/data/repo/cell-notes.ts",
  "src/data/repo/computed.ts",
  "src/data/repo/import-plan.ts",
  "src/data/repo/investment-validation.ts",
  "src/data/repo/rule-validation.ts",
  "src/data/repo/settings.ts",
  "src/data/repo/transactions.ts",
];

// Where a record's meaning, storage, sync or sign-in lives. `src/data`'s
// hooks and live state are React glue over the repository and stay out.
// `parts/db-parts.ts` keeps a corrupt copy whose rows may exist nowhere else;
// `data/write.ts` stamps whose each row is.
const MUTATION_RELEVANT = /^src\/(?:(?:(?:kit\/)?(?:domain|db|sync|auth|services)|data\/repo)\/.*\.(?:[cm]?js|tsx?)|parts\/(?:db|session|sync|reminder)-parts\.ts|data\/write\.ts)$/;

// Files in that scope with no logic to mutate: generated migrations; the schema,
// whose mutants are all static and test a mirror of what Postgres enforces;
// generated Supabase types; server and web stand-ins that only throw; the kit's
// photo sending and dead letters, which Helix loads and runs only through its retry (gital and fiala hold the rest).
const MUTATION_EXCLUDED = /^src\/(?:db\/migrations\/|kit\/db\/devtools-absent\.js$|kit\/sync\/(?:photos|dead-letters)\.ts$|kit\/db\/expo-sqlite\.server\.js$|sync\/database\.types\.ts$|kit\/sync\/realtime-absent\.js$)/;

export const { isMutationScoped, selectMutationScope, shard } = mutationScope(SENTINEL_SCOPE, MUTATION_RELEVANT, MUTATION_EXCLUDED);

export default {
  ...broadConfig,
  mutate: shard(),
  // Reported, not enforced here: `scripts/check-mutation-ratchet.mjs` owns
  // the pass and the fail.
  thresholds: { ...broadConfig.thresholds, break: null },
};
