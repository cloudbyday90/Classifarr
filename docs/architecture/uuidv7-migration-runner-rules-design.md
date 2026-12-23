# Migration runner rules

December 11, 2026. Unit P0-4 of the
[UUIDv7 key replacement program](uuidv7-key-replacement-program-design.md).
Migrations the program adds get a declared class, a real per-file time bound,
a lint, and a measured duration. The bare in-process runner gains the
older-image guard that the supervised and external paths already have. No
schema changes, and no existing migration file is edited.

## Regime boundary

`UUID_PROGRAM_FIRST_MIGRATION` in `server/src/config/migrationClass.mjs` marks
the first file the rules apply to. No program migration exists yet, so the
constant is the filename prefix `20261122_200001_`, one second after the newest
existing file (`20261122_200000_widen_reclassification_history_links.sql`).
All 343 existing files sort before it and are exempt. Any later file is in
regime. The trailing underscore makes the prefix sort like a filename under
`compareMigrations`, so the runner, the lint and later units compare it the same
way. The first program migration replaces the constant with its own exact file
name.

`isUuidProgramMigration(filename)` compares timestamp prefixes, so numeric
legacy files are never in regime. Two consequences follow:

- A non-program migration added on `main` after this point is in regime too and
  needs a header. When the branch is rebased onto such a file, move the boundary
  past it rather than edit an applied file.
- A same-second filename that sorts before a pinned boundary name stays exempt.

Update 2026-12-22: the branch was rebased onto v0.49.7-beta, which shipped four
migrations through `20261219_180000_retry_result_check.sql` without a header. The
two unreleased program files were renamed to `20261222_120000` and
`20261222_120100`, and the boundary moved with the first of them. The released
files are exempt and unchanged.

## Class header

Line 1 is the licence line. Line 2 is:

```text
-- classifarr-migration: class=<additive|expand|contract|tighten> [domain=<slug>] [requires=<gate>,...]
```

`parseMigrationClassHeader` is the one parser. The runner and
`scripts/check-migrations.mjs` both call it. It returns
`{ ok: true, header }` or `{ ok: false, reason }` with a fixed reason ID. The
module imports nothing, because CI runs the lint before server dependencies are
installed.

- Keys are separated by single spaces, may appear in any order, and may not
  repeat. Unknown keys are rejected.
- `domain` is snake_case, at most 63 characters, and is required for `expand`,
  `contract` and `tighten`. The reconciler uses it to enrol background work.
- `requires` is a comma list with no spaces and no duplicates. It is accepted
  only on the gated classes, `contract` and `tighten`. Gates are `dump` and
  `reconcile:<domain>`; anything else is `gate_unknown`. The contract gate
  (P0-9) may extend `MIGRATION_GATE_KINDS`.

This unit only parses and lints classes. Gate behaviour arrives with P0-9.

## Time bound

For an in-regime file, the runner issues one statement inside the file's
transaction, before the file's SQL:

```sql
SET LOCAL lock_timeout = '5000ms'; SET LOCAL statement_timeout = '90000ms'; SET LOCAL transaction_timeout = '90000ms'
```

The values come from `MIGRATION_TIME_BUDGET` in
`server/src/config/migrationTimeBudget.mjs`:

| Setting | Limit | Why |
| --- | --- | --- |
| `lock_timeout` | 5 s | Existing precedent in recent migrations and the maintenance session |
| `statement_timeout` | 90 s | Replaces the inherited value: 10 min in maintenance, the 30 s pool default in process. Both paths now agree |
| `transaction_timeout` | 90 s | The production hard limit for the whole file (three times the rehearsal budget) |

`MIGRATION_REHEARSAL_BUDGET_MS` is 30 s. The rehearsal harness (P0-11) fails a
file above it on the 10x copy. Production only reports it: a file over 30 s is
logged as a warning and its `migration_committed` event carries
`overBudget: true`. The readiness card that shows it is later work.

The runner takes an optional `timeBudget` that may only lower a limit. Tests
and the rehearsal harness use it. Raising, zero, fractional or unknown settings
throw.

`transaction_timeout` terminates the session. On the maintenance path the
pinned-session lease treats that as a failed, rolled-back attempt, the
diagnostic report records SQLSTATE `25P04`, and the session's maintenance lock
goes with the session. On the in-process path the transaction helper discards
the client. Legacy files run exactly as before, with no `SET LOCAL`.

### Files may lower lock and statement limits only

PostgreSQL arms `transaction_timeout` only when no timer is running. Once the
runner has armed it, a file's own `SET LOCAL transaction_timeout` has no effect,
up or down, except `0`, which disarms it. The integration suite shows both. So
the lint forbids setting `transaction_timeout` in a file in any form. Files may
lower `lock_timeout` and `statement_timeout` with `SET LOCAL`. A file that needs
a shorter whole-file bound needs a runner-side change first.

## Measurement

`migration_committed` now carries `durationMs`, measured from just before
`BEGIN` to after `COMMIT` with a monotonic clock. It also carries `overBudget`
and `migrationClass` (`null` for legacy files). The info log line is
`Applied: <file> (<n> ms)`. The diagnostic recorder keeps only its own fields,
so the saved report format is unchanged. No ledger column is added.

## Lint

`scripts/check-migrations.mjs` runs the naming check as before, then applies
`lintProgramMigration` from `scripts/migration-rules.mjs` to each in-regime file.
The checks are text rules over comment-stripped SQL, not a parser. Dollar-quoted
bodies are treated as code, so dynamic SQL inside `DO` blocks is still checked.

| Rule | Applies to |
| --- | --- |
| Line 2 is a valid class header | Every in-regime file |
| No `CONCURRENTLY` index build, drop, reindex or partition detach | Every file |
| No `ADD COLUMN` with a `uuidv7()`, `uuidv4()` or `gen_random_uuid()` default: add the column nullable, then `ALTER COLUMN ... SET DEFAULT` | Every file |
| No `SET NOT NULL` on `uid` or `*_uid`, no `VALIDATE CONSTRAINT` whose name contains a `uid` word, no `ADD PRIMARY KEY` over a uid column | Ungated classes |
| `lock_timeout` and `statement_timeout` only through `SET LOCAL` or a transaction-local `set_config`, as a literal no larger than the budget; no `0`, `DEFAULT` or `RESET` | Every file |
| No `transaction_timeout` setting at all | Every file |
| No top-level `BEGIN`, `COMMIT`, `ROLLBACK`, `END` or `START TRANSACTION` | Every file |
| No column drop or rename | `expand` |
| A `DO` block raising SQLSTATE `CF001` | `contract` |

The transaction-control rule is not in the spec. A `COMMIT` inside a file ends
the runner's transaction and its `SET LOCAL` limits, and splits the file from
its ledger row. Run over the 343 existing files, it flags only the 7 that really
contain `BEGIN;` and `COMMIT;`.

`CONTRACT_PRECONDITION_SQLSTATE` is `CF001`. PostgreSQL defines no class `CF`.
The spec proposed it without fixing it; P0-9 maps it to a held outcome.

The generator `npm run migration:create` now writes the one-line licence and a
`class=additive` header on line 2, and notes the time bound. The author changes
the class where needed.

## Older-image guard

`MigrationRunner.runSteps` now calls `assertKnownMigrations(applied, allFiles)`
before it computes the pending set. It throws the same
`schema_version_not_supported` as the supervised and external paths, so the
sanitized diagnostic reason is unchanged. Before throwing, the runner logs what
happened and what to do. A newer build or another branch sharing the database
applied the listed files. Run that build, or give the checkout its own database
(`POSTGRES_DB`). Do not delete `schema_migrations` rows. The log names up to 10
unknown files.

A non-empty ledger with no packaged files refuses with
`schema_migration_files_unavailable`. This avoids a misleading "newer schema"
report when `MIGRATIONS_DIR` points at nothing. The old runner reported such a
database as up to date.

An in-regime file without a valid header fails before its transaction opens
(`migration_class_header_invalid`). The lint keeps such a file from shipping.

`assertKnownMigrations` stays in `databaseSchemaReadiness.mjs`. The runner
imports it, which makes an import cycle with that module. Neither module calls
the other at load time, so the cycle is safe. Moving the function would have
changed a second digest-pinned file.

## Room for later units

- P0-6 can return a held result from `runSteps` beside the existing return
  shape. `planMigration` is where a gated file is classified.
- P0-7 reads `header.domain` to enrol reconcile work.
- P0-9 evaluates `header.requires` before a gated file. It maps `CF001`, and any
  other failure of a gated file, to held.
- P0-11 passes its own `onEvent` and reads `durationMs`. It may lower the budget
  through `timeBudget`.

## Ownership

`server/src/config/migrations.mjs` is pinned under review `analysis_debt`. Its
source digest changes; its analysis digest does not, because the unit adds no
protected write or non-literal query. The two new configuration modules need no
entry.
