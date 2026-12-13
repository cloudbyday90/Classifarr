# Rebuild class and destructive-statement lint outcome

A gated `rebuild` migration class now empties a table whose data is disposable and gives
it a UUIDv7 key in place, in one release, through the contract gate with the same backup,
hold, retry and cancel behaviour as a contract. The reference manifest can mark a key
`"strategy": "rebuild"`, and the validator refuses the mark on any table something kept
points at. The migration check confines a rebuild file to marked tables, and refuses
`TRUNCATE`, `DROP TABLE` and an unbounded `DELETE` in every other program file. No
packaged table is marked. See the [design](uuidv7-rebuild-class-design.md) and the
[program record](uuidv7-key-replacement-program-design.md).

Date: 2026-12-12. Source commit: `cbd11b2540fe8b35bfa8ee5b00941db90332fc03` (changes
uncommitted on `uuidv7-phase0` at the time of writing).

## What shipped

| File | Change |
| --- | --- |
| `server/src/config/migrationClass.mjs` | Class `rebuild` (gated, domain required); `effectiveMigrationRequires` always adds `dump`; a `reconcile:` gate in a rebuild header is refused (`requires_reconcile_not_allowed`) |
| `scripts/migration-rules.mjs` | `splitSqlStatements`, `rebuildTablesFromManifest`; the rebuild statement list and touch rules; the destructive-statement rule for every other class; `lintProgramMigration(contents, { rebuildTables })` |
| `scripts/check-migrations.mjs` | Reads the rebuild marks from `database/schema/reference-manifest.json` |
| `server/src/scripts/referenceManifest/manifestRebuildRules.mjs` | New: `rebuildBlockers`, `rebuildRuleIssues`, refused exposures |
| `server/src/scripts/referenceManifest/manifestSchema.mjs` | Optional `strategy: "rebuild"` on a key; the legacy pairing rule covers rebuilt keys; rebuild rules in `validateReferenceManifest` |
| `server/src/scripts/uuidRehearsal/verifier.mjs` | Key type and default per snapshot; `rebuiltTables`; rebuilt tables checked as empty with a `uuidv7()` key; a key converted outside a rebuild is a finding |
| `server/src/scripts/uuidRehearsal/pipeline.mjs` | Passes the marked tables to the comparison; names rebuilt tables in the check detail |
| `server/src/scripts/uuidRehearsal/gatedFixtures.mjs`, `interruption.mjs`, `receipt.mjs` | A rebuild probe table and a six-statement rebuild file; boundary interruption of the rebuild; `interruption.gated.rebuild` in the receipt |
| `server/src/scripts/inventoryWriterCompatibility/ownershipReview.json` | Digests of the three pinned rehearsal files refreshed; no review added |
| `server/src/__tests__/integration/uuid-lifecycle-drill.test.mjs` | Rebuild case (5 tests) on its own database in the same container |
| `server/src/__tests__/integration/uuid-rehearsal.test.mjs` | Rebuild boundary assertions |
| `server/src/__tests__/migrationClass.test.mjs`, `contractGate.test.mjs`, `scripts/referenceManifestDiff.test.mjs`, `scripts/uuidRehearsal.test.mjs` | Class, requirements, gate reasons, marker rules, verifier, fixtures |
| `scripts/__tests__/check-migrations.test.mjs` | Rebuild lint, destructive lint, release order, manifest reading, statement split |
| `docs/migrations.md` | Class table, the rebuild and destructive rules, rebuild under "Applying an update that changes existing data", release order |
| `docs/architecture/uuidv7-key-replacement-program-design.md` | Named exception, pilot scope and phasing, unit row |

## Decisions as implemented

- **Class.** `rebuild` is gated and needs a domain. Its effective requirements are exactly
  `dump`. No reconcile domain, so no CF001 precondition block. The runner, gate, upgrade
  assessment, coordinator, backup driver, upgrade page and readiness card read
  requirements through `readMigrationGates`, so none of them names a class and none
  changed. Operators never see the class name, so no copy changed.
- **Marker.** `"strategy": "rebuild"` on a key, absent meaning migrate. A rebuilt key must
  drop its legacy value and be `legacy` or `contracted`. The mark stays after the rebuild
  applies.
- **Eligibility.** Refused on a table targeted by any reference, gateway reference,
  cursor, internal text ID column or declared JSON path (all roles), on a table whose IDs
  an external surface carries, on a table with an immutable column or path, and for
  exposure A, B or E. C and D may be rebuilt.
- **`storedIn` does not block.** A surface's `storedIn` names where a copy of its value is
  kept, which is outbound; a stored value that must never change is already an immutable
  column or path and is refused as such. With `storedIn` counted, `error_log` and three
  web search telemetry tables would have been refused although nothing points at them.
- **Touch** is "named as the statement's target" by one of the listed statements. A
  rebuild file may run nothing else, so the touched set is complete for a text check.
- **Destructive rule.** Applies to every program file except a rebuild file, and to a
  file whose header does not parse. Dollar bodies are code, literals included;
  top-level single-quoted literals are data.
- **No packaged mark.** Eligibility is confirmed when each table's phase starts. The
  drill and tests use their own manifests.

## Verification

All runs on Windows 11 with Node 24.18.1; integration suites against Testcontainers
PostgreSQL 18. Server suites through `server/scripts/run-jest.mjs`.

| Check | Result |
| --- | --- |
| `npm run test:tooling:migrations` | 27 of 27 passed |
| `npm run migration:check` | Passed; the two program files on the branch pass both new rules |
| Server unit: `migrationClass`, `contractGate`, `referenceManifest`, `uuidRehearsal`, `migrations.test`, `upgradeHoldAssessment`, `uuidReconcileStatus`, `upgradeCoordinator`, `upgradeReadiness`, `codeHealth`, `policyProductLanguageSurfaceScan`, `upgradeMaintenance`, `preContractDump`, `uuidReconcileRegistry` | 21 suites, 39,961 tests passed |
| Integration `uuid-lifecycle-drill` | 13 of 13 passed, including the 5 rebuild tests |
| Integration `uuid-lifecycle-drill`, `contract-gate`, `uuid-rehearsal`, `migration-runner-rules`, `migration-system`, `upgrade-maintenance-plumbing`, `selected-upgrade-maintenance`, `pre-contract-dump`, `upgrade-readiness`, `reference-manifest`, `uuid-reconcile` | 11 suites; 84 passed, 2 skipped, none failed; 210 s |
| Client `Upgrade` and `upgrade` suites | 9 files, 69 tests passed |
| Server lint, typecheck, `lint:knip`, `lint:knip:production`, client lint, `lint:docs`, `check-copyright`, `inventory:ownership:check`, `git diff --check` | Passed |

## Deviations

- **Group rebuilds are refused.** The analysis lists three pairs that must be rebuilt
  together (`pattern_match_log` with `discovered_patterns`, `clarification_responses` with
  `clarification_questions`, the reclassification batch tables). The strict rule refuses
  any inbound reference, so the referenced half of each pair is refused today. Extending
  the rule is a follow-up for the phase that wants it.
- **Diagnostic JSON paths block.** The brief named link, idempotency and evidence paths;
  the validator refuses every declared path that targets the table, so
  `enrichment_retry_queue` is refused by three diagnostic paths among other entries.
- **The rehearsal verifier fails closed on contracts.** Before this unit a contracted key
  made the legacy lookup query fail; now it is a named finding. The pilot's first contract
  must add the contracted lookups.
- **Receipt shape.** `interruption.gated` gained `rebuild` inside the existing `v1`
  contract; receipts are local developer files under `.tmp/`.
- **`docs/migrations.md`** describes the rebuild class for developers and how such an
  update waits, although no packaged file uses it yet. `RELEASE_NOTES.md` is unchanged:
  nothing operator-visible ships until a rebuild file does.

## Follow-ups

1. The post-rebuild refill job (new `schema_upgrade_work` kind, bounded background work
   with saved status and cancel, a status card) with the first phase that rebuilds a table
   needing it (collections, profiles, embeddings).
2. The pilot's `rag_logs` rebuild: reader and writer check at pilot start, then the mark,
   the rebuild file and the manifest state change in one commit. The in-app restore of
   the pre-contract backup must be built before that release ships.
3. A group-rebuild extension of the eligibility rule if a phase needs one.
4. Contracted lookups in the rehearsal verifier with the pilot's first contract.
