# Upgrade readiness and lifecycle drill outcome

A CI drill now runs one key replacement end to end on test-only tables against
PostgreSQL 18, release by release and as a one-shot upgrade that skips the release
carrying the expand file. CI checks that, among a release's new files, a file that
needs pre-contract work sorts before every file that does not, against the previous
release tag; the runtime does not hold for it. Administrators see
an **Upgrade readiness** card on the System page with saved results of cheap checks
run every six hours, one Command Center alert while a check would hold a future
update, and a button that rehearses the pre-contract backup and deletes it. See the
[design](uuidv7-upgrade-readiness-design.md) and the
[program record](uuidv7-key-replacement-program-design.md).

Date: 2026-12-12. Source commit: `234dca483b32d5195bb5fbfc487b3df4b07cba64` (changes
uncommitted on `uuidv7-phase0` at the time of writing).

## What shipped

| File | Change |
| --- | --- |
| `server/src/config/migrationClass.mjs` | `requiresPreContractWork`, `findGatedOrderViolation`: pure helpers used by the CI check only |
| `scripts/migration-rules.mjs`, `scripts/check-migrations.mjs` | `compareReleaseTags`, `readReleaseBoundary`, `findReleaseOrderViolation`; the CI check and its skip note |
| `.github/workflows/ci.yml` | Build and Test checks out full history and tags |
| `database/migrations/20261222_120100_add_schema_upgrade_work.sql`, `database/schema/current.sql` | Work kind `upgrade_readiness` in the CHECK and table comment, edited in place |
| `database/schema/reference-manifest.json` | `workRow.mjs` and the readiness store as writers and readers of the work row's JSON and reason |
| `server/src/scripts/inventoryWriterCompatibility/ownershipReview.json` | Migration and snapshot digests refreshed; the rehearsal entry joins the `analysis_debt` review |
| `server/src/services/schemaUpgradeReadiness/reasons.mjs` | New: check ids, states, blocker and notice reasons, rehearsal reasons |
| `server/src/services/schemaUpgradeReadiness/store.mjs` | New: the two work rows, whitelisted saved details, compare-and-set rehearsal changes |
| `server/src/services/schemaUpgradeReadiness/checks.mjs` | New: the seven checks |
| `server/src/services/schemaUpgradeReadiness/rehearsal.mjs` | New: the backup rehearsal |
| `server/src/services/schemaUpgradeReadiness/service.mjs` | New: checks, status, actions, interrupted-row recovery |
| `server/src/services/upgradeReadinessScheduler.mjs`, `server/src/services/scheduler.mjs` | New schedule (5 minutes, then every 6 hours); stop on reset |
| `server/src/routes/systemRouteUpgradeReadiness.mjs`, `server/src/routes/systemRouteShared.mjs` | New strict administrator routes |
| `client/src/api/systemHealthApi.js` | Status, start and cancel calls |
| `client/src/utils/upgradeReadinessPresentation.js`, `client/src/components/system/UpgradeReadinessCard.vue`, `client/src/views/System.vue` | New card |
| `client/src/composables/useCommandCenterData.js` | One alert while any blocker exists |
| `server/src/__tests__/integration/uuid-lifecycle-drill.test.mjs` | New drill (8 tests), including the one-shot skip-release upgrade |
| `server/src/__tests__/integration/upgrade-readiness.test.mjs` | New (7 tests) |
| `server/src/__tests__/upgradeReadiness.test.mjs`, `server/src/__tests__/migrationClass.test.mjs` | Checks, routes, schedule, copy parity; the ordering helpers |
| `scripts/__tests__/check-migrations.test.mjs` | Tag order, boundary with a stand-in git, release order |
| `client/src/__tests__/UpgradeReadinessCard.test.js` and Command Center suites | Card and alert |
| `docs/migrations.md`, `docs/api/system.md`, `RELEASE_NOTES.md` | Order rule, readiness section, endpoints, release note |

## Decisions as implemented

- **Gated** means effective requires are non-empty (a contract adds `reconcile:<domain>`
  and `dump`). A bare `tighten` is ungated, so it may sort anywhere.
- **No runtime hold.** The runner, the upgrade hold assessment and the hold reasons are
  unchanged from the source commit. The runner cannot see release boundaries, and a
  skip-release upgrade (N-1 to the N+1 contract release in one run) must keep working,
  so pending ungated files that sort before a contract apply first and the contract is
  held only for its own preparation and backup.
- **CI check.** Newest reachable `v*` tag not pointing at HEAD, in semantic version
  order, listed with `git ls-tree`; skip note on a shallow clone or no tags. Build and
  Test now uses `fetch-depth: 0` (as the database tests job does); locally it reports
  "passed (2 file(s) new since v0.49.5-beta)".
- **Blockers** are exactly the four in the brief: PostgreSQL below 18, `pg_dump`
  missing or older than the server, a table the role cannot read, too little free
  space. Everything else is a notice or information.
- **Rehearsal** uses the pre-contract backup's dump, verify, disk admission and attempt
  removal directly, never `takeVerifiedDump`, so it writes no manifest and is never
  evidence or counted by retention. It holds lock 2024 shared on its own connection,
  runs as a scheduler task, and its file is always removed.
- **Storage** is two rows of the new kind in `schema_upgrade_work`; the CHECK was
  edited in the existing migration (new file digest `86871c03...51ad`), not by a second
  migration.
- **Ownership review**: at the 100-group cap, the rehearsal's entry joins
  `analysis_debt`, whose gap (`indirect_query_argument`) is the same kind: a local query
  wrapper static analysis cannot follow. The review reason gains one dated sentence.

## Verification

All runs on Windows 11 with Node 24.18.1; integration suites against Testcontainers
PostgreSQL 18. Server suites through `server/scripts/run-jest.mjs`.

| Run | Result |
| --- | --- |
| Lifecycle drill (`uuid-lifecycle-drill`), after the revision | 8 of 8 passed in 23.0 s. Release by release: expand alone, dual writes, an older writer's NULL key, reconcile, real `pg_dump` and verification inside the database container, contract, shape and lookup checks, evidence unchanged, restore into a second database equal to the pre-contract catalog. One-shot skip from the pinned release: base and expand applied in the same run, contract held for `reconcile_incomplete` and `dump_required`, reconcile, a real backup in its own directory, contract applied, the same shape, lookup and evidence checks, and a ledger and schema equal to the release-by-release result. Interruption driver on the expand and contract files |
| Integration after the revision: drill, contract gate, runner rules, maintenance plumbing, selected maintenance, reconcile, readiness | 7 suites, 56 passed in 41.4 s |
| Server unit after the revision: runner, class, maintenance plumbing and copy, reconcile status (the assessment), contract gate, coordinator, readiness, code health, product language scan | 12 suites, 39,708 passed |
| Client after the revision: upgrade maintenance view and presentation, backup presentation, preparation card, readiness card | 5 files, 46 passed |
| First draft, before the revision: rehearsal, runner rules, migration system, maintenance plumbing, constructor backfill, selected maintenance integration | 6 suites, 65 passed in 43 s |
| First draft: targeted server unit (runner, class, gate, reconcile, maintenance, coordinator, work routes, dump, runtime) | 17 suites, 543 passed |
| Migration tooling (`npm run test:tooling:migrations`) | 20 of 20 passed |
| First draft: targeted client (card, Command Center, System view, API, preparation card, maintenance) | 18 files, 166 passed |
| First draft, full server unit suite (root equivalent `npm --prefix server run test:unit`) | 1,999 suites, 67,044 tests: 67,041 passed, 1 skipped, 2 failed (both described below); the code health suite then passed with the fix (4 suites, 39,423 tests with the readiness unit suites) |
| First draft: full client (`run-vitest.mjs run`) | 502 files, 8,007 passed |
| Gates, after the revision | server lint, typecheck, knip, knip production; client lint; docs lint; ownership check (`failures: []`); copyright; migration check; `git diff --check`: all exit 0 |

The full server unit run found one real failure, fixed before this record: the code
health scan rejected an interpolated column list in the readiness store; the
statements now carry the list literally. Its remaining failure was the known
`node24SecurityRuntime` DNS case, which is unrelated.

## Deviations

- **Revised 2026-12-12: the ordering rule is CI only.** The first draft also held the
  update at runtime, before applying anything, with a new reason
  `gated_update_out_of_order` whenever a pending ungated file sorted before a pending
  gated one. Because the runtime cannot see release boundaries, that hold also refused
  every skip-release upgrade, which the program record requires to work. By the user's
  decision the hold, its reason, its copy (server and client), its assessment and their
  tests were removed; the runner, assessment and contract gate suites are back to the
  source commit. The CI check is unchanged. The drill's refused one-shot skip became a
  converging one-shot skip, and the release-by-release path was kept.
- `platform_unsupported`, `connection_unsupported` and `storage_unavailable` are notices,
  not blockers, because the attestation or a folder fix still lets an update proceed.
- The Command Center readiness alert is not shown when its only blocker is the
  PostgreSQL version and the existing PostgreSQL version alert is already shown, so the
  same cause is not listed twice.
- The routes reuse the upgrade status and work action rate limits instead of new ones.
- `contractGateRecord.mjs` was already listed in the reference manifest. The
  `resume_after` note was left unchanged because the extended note exceeded the
  manifest's 400-character limit; only the writer and reader lists changed.
- `current.sql` was edited by hand to the catalog form: the snapshot tools build Docker
  images, which this unit could not do.
- A rehearsal holds one scheduler admission slot and one pool connection for its run,
  up to the backup time limit (at most 60 minutes). Its file names reuse the backup's
  attempt grammar, so the backup driver's leftover cleanup also removes files from a
  crashed rehearsal.

## Follow-ups

1. Regenerate `database/schema/current.sql` with the snapshot tools on a machine that
   may build images, and confirm the hand edit matches.
2. Watch the first CI run of Build and Test with full history for checkout time.
3. Consider a dedicated rate limit for the rehearsal actions if the shared one proves
   too loose or too tight.
