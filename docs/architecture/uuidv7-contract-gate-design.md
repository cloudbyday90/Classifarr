# Contract gate design

Unit P0-9 of the [UUIDv7 key replacement program](uuidv7-key-replacement-program-design.md).
A gated migration file (class `contract` or `tighten`) is applied only when everything it
depends on holds, checked by the runner itself right before the file runs. A failed
attempt rolls back and becomes a held upgrade, not a container exit. Administrators see
the apply step on the upgrade page and can cancel or retry it. The
[outcome](uuidv7-contract-gate-outcome.md) records what shipped; the
[pre-contract restore design](uuidv7-pre-contract-restore-design.md) is the restore half
of this unit and is design only.

## Scope

- Gate evaluation in `MigrationRunner` before each pending gated file; one effective
  requirements function shared by the runner, the upgrade hold assessment and the lint.
- SQLSTATE `CF001` from the file's precondition block: a fixed message grammar, the
  `contract_precondition_failed` hold, and re-opened reconcile work.
- Every other failed attempt of a gated file: the `contract_attempt_failed` hold with a
  saved diagnostic, automatic retries, and a cap of three attempts.
- The gate record: a `schema_upgrade_work` row of kind `contract_gate`. No migration.
- Administrator Cancel and Retry routes, coordinator status and the upgrade page.
- Not in scope: restore code, any packaged gated file, the rehearsal harness (P0-11) and
  the readiness card (P0-12).

## Effective requirements

`effectiveMigrationRequires(header)` in `server/src/config/migrationClass.mjs` is the only
reading of what a gated file requires:

- an ungated header requires nothing;
- a `tighten` file requires exactly the gates its header lists;
- a `contract` file requires its header's gates plus `reconcile:<its domain>` and `dump`,
  whether or not the header lists them.

`readMigrationGates(contents)` wraps it with the parsed header, the reconcile domains and
whether a backup is required. It is used by:

| Caller | Use |
| --- | --- |
| `MigrationRunner.readGates` (`config/migrations.mjs`) | Which pending file goes through the gate, and with which requirements |
| `upgradeHoldAssessment.mjs` (`pendingGates`, `pendingReconcileDomains`) | The domains every pending gated file needs, and the held file's backup and record |
| `scripts/migration-rules.mjs` (`checkPreconditionRaises`) | A gated file whose effective requirements name a reconcile domain must have a `CF001` precondition block; every contract file does |

## Runner flow

`runSteps` keeps its order and its older checks (ledger guard, PostgreSQL admission). For
each pending file, `readGates` returns null for legacy and ungated files, which run as
before. A gated file goes through `applyGatedMigration` in three transactions on the
runner's connection:

1. **Admit** (`createContractGate().admit`), in its own transaction with
   `statement_timeout` 5 s and `lock_timeout` 3 s. It reads the database clock and the
   ledger, creates the gate record on first use and locks it (`FOR UPDATE`), reads the
   reconcile work of the required domains, and for `dump` reads the backup row and checks
   the evidence itself: the manifest in the backup directory, or the administrator's
   attestation saved in the row, both bound to this file and the current ledger digest
   and within the freshness window (`readPreContractEvidence`). The row's own status is
   never evidence. `contractGateReasons` gives the hold reasons in a fixed order:
   `reconcile_paused`, `reconcile_incomplete`, the backup's `dump_*` reason, then the
   record's reason. If any holds, the first reason is noted on a pending record and the
   runner returns the held outcome with `heldBefore` set to this file. Otherwise the
   attempt is counted (`status = 'running'`, `attempts + 1`, `revision + 1`) and committed
   before the file runs, so a crash still counts.
2. **Apply**: the file's usual transaction with the per-file time budget. Before the SQL,
   `lockForApply` locks the record and requires `running` at the admitted revision, so a
   Cancel that won the race stops the attempt (`ContractGateChangedError`, held, nothing
   counted twice). After the ledger row, `markApplied` sets the record `complete` in the
   same commit.
3. **Record the failure**, after a rollback, in a new bounded transaction: the failed
   attempt and its fixed diagnostic fields, and for a precondition failure the re-opened
   reconcile work. If this cannot be saved (the session was terminated), the record stays
   `running` and is read as an interrupted attempt.

Nothing at or after a held file is applied. A gated file never reaches `applyMigration`
without an admission: `applyMigration` throws `contract_gate_required` for a gated plan
without a gate. If the admit transaction itself fails, or the work table is missing (a
packaging defect), the runner fails as for any file (exit 1).

Callers that cannot serve a held outcome (`returnHeldOutcome` false) receive it as an error
carrying `.outcome`, as before.

## Re-run paths

Every path that applies migrations constructs `MigrationRunner` with the default
`createContractGate()`:

- the supervisor's maintenance child at container start and its one re-run after upgrade
  maintenance exits ready (79);
- the selected deployment's re-run inside its selection lease;
- explicit schema maintenance (`runDatabaseSchemaMaintenance`), which exits 77 on a held
  outcome;
- the in-process runner.

The upgrade coordinator never applies the file. When the gate record is the only reason
left and its retry wait has passed, the assessment finds nothing holding the update, the
coordinator requests the ready exit, and the maintenance re-run applies the file through
the gate. A held re-run returns to upgrade maintenance. When the maintenance session is
lost during a held run (the attempt hit `transaction_timeout`, which terminates the
session), `runDatabaseSchemaMaintenance` returns the held result without its postflight
checks, so the supervisor enters upgrade maintenance instead of exiting.

## SQLSTATE CF001

A gated file that requires reconciled data starts with a precondition `DO` block that
counts what would make the contract wrong and raises SQLSTATE `CF001` with a fixed message:

```text
contract_precondition_failed reference=<table>.<column> check=<check> count=<n>
```

- `reference` is the reconcile registry's `referenceId`, `<table>.<legacy column>`, for
  example `error_log.id` or `rag_logs.error_log_id`; lower-case identifiers of at most 63
  characters.
- `check` is one of `uid_missing` (a row of the converted table has no `uid`),
  `reference_uid_missing` (a referencing row whose target exists has no `<ref>_uid`),
  `reference_uid_mismatch` (`<ref>_uid` differs from the target's `uid`) and
  `reference_orphaned` (the target row is gone and the reference does not survive target
  deletion).
- `count` is a positive integer without leading zeros.

`parseContractPreconditionMessage` reads the filled message strictly; an unreadable message
keeps only the SQLSTATE. The page shows the reference id, check and count with fixed copy,
never the message text.

### The block pattern

One `IF ... THEN RAISE` per check and reference, inside a single `DO` block before any
change. The orphan check is emitted only for references whose manifest entry does not
`survivesTargetDeletion`; a surviving reference keeps its value when the target goes and
is not counted. The documented form is the lint fixture
`scripts/__tests__/fixtures/migrations/contract-precondition-pass.sql`:

```sql
DO $precondition$
DECLARE
  failures bigint;
BEGIN
  SELECT count(*) INTO failures FROM error_log WHERE uid IS NULL;
  IF failures > 0 THEN
    RAISE EXCEPTION 'contract_precondition_failed reference=error_log.id check=uid_missing count=%', failures
      USING ERRCODE = 'CF001';
  END IF;
  -- reference_uid_missing, reference_uid_mismatch and reference_orphaned follow the same form.
END $precondition$;
```

The lint (`scripts/migration-rules.mjs`):

- a gated file whose effective requirements name a reconcile domain (every contract file)
  must have a `DO` block that raises `CF001`;
- `CF001` in an additive or expand file is rejected as reserved;
- every `RAISE` of `CF001` must contain a literal that matches the grammar, with `%`
  placeholders allowed for the reference, check and count (`RAISE ... '%'` or
  `format('%s')`), or a literal count.

`contract-precondition-fail.sql` is the failing fixture (free-text message).

### Mapping and reconcile re-open

The runner maps `CF001` anywhere in the error's cause chain to the hold
`contract_precondition_failed` with failure kind `precondition`. `recordFailure` then calls
`reopenDomainReconcileWork` for the file's reconcile domains and for the domain the named
reference belongs to. Every complete enrolment row of those domains becomes `running`
with `resume_after = {phase: 'verify', sweep, after: null}`, attempts reset and
`revision + 1`; paused, failed and unfinished rows are left as they are, so an
administrator's pause still holds. The reconciler's verify step then re-counts and repairs,
and `reconcile_incomplete` holds until the domain is verified again. A precondition failure
waits for no backoff: once every required domain is reconciled, the next check admits the
file.

## Other failures and the attempt cap

Any other failure of the apply transaction is `contract_attempt_failed`, with a failure kind
from the SQLSTATE: `timeout` (`25P04`, `57014`), `lock_timeout` (`55P03`), `database_busy`
(`40P01`, `40001`), `connection_lost` (class `08`, `57P01`-`57P03`, socket errors, or a
terminated client), otherwise `sql_error`. A record left `running` is `interrupted`.

The migration diagnostic is saved as for any failed file, with the hold reason as the error
and the database error as its cause, and its kind is persisted as failed with the held
outcome. The record keeps only `failure`, `sqlstate` and, for a precondition, `referenceId`,
`check` and `count`.

Attempts are counted per record and persist across restarts. After the first and second
failed attempt the file is held until 60 s and then 120 s have passed since the failure, by
the database clock. After the third it waits for an administrator's Retry, which resets the
count. Non-gated files keep their behaviour: a failure exits 1.

## The gate record

One `schema_upgrade_work` row per gated file: `work_kind = 'contract_gate'`,
`work_key = <file name>`, `domain = <header domain>`.

| Column | Use |
| --- | --- |
| `status` | `pending` (waiting to be applied), `running` (an attempt was counted), `complete` (applied, same commit as the ledger row), `failed`, `cancelled` |
| `reason_id` | The hold reason: the first gate reason on a pending record, `contract_precondition_failed`, `contract_attempt_failed`, or `operator_confirmation_required` when cancelled |
| `attempts` | Counted attempts since creation or the last Retry |
| `revision` | Compare-and-set for the runner and administrator actions |
| `resume_after` | The saved failure fields only |
| `started_at`, `updated_at`, `completed_at`, `verified_at` | Attempt start, last change (the retry wait is measured from it), applied time |

The table, its kind check and the restricted runtime grants already exist from the
reconciler unit, so no migration is needed. The reference manifest lists
`contractGateRecord.mjs` as a writer of `reason_id` and `resume_after`.

## Administrator actions

`POST /api/upgrade/apply/cancel` and `POST /api/upgrade/apply/retry`, only in upgrade
maintenance, behind the same gate, a limiter of 10 a minute, authentication and the admin
session as the backup actions. The body is exactly
`{ workKind: 'contract_gate', workKey, revision }`.

- **Cancel** while the record is pending or failed with fewer than three attempts: status
  `cancelled`, `operator_confirmation_required`. It means "do not apply automatically".
- **Retry** when cancelled or failed: status `pending`, attempts reset.

Both lock the record and change it only at the revision shown. A repeated request answers
`changed: false`; an older revision answers 409 `UPGRADE_WORK_REVISION_CONFLICT`; another
file answers 404 `UPGRADE_WORK_NOT_FOUND`; a ready or stopped coordinator answers 409
`UPGRADE_WORK_ACTION_UNAVAILABLE`. A change is logged with the administrator's account and
starts a check at once.

## Coordinator and page

The assessment returns the held file's record as `gate`. The coordinator's `apply` step is
built from it (`summarizeApplyStep`), `lastError` falls back to the apply step after the
backup's, and the status gains an `apply` object (`presentApplyStatus`: status, reason,
attempts and maximum, failure kind, SQLSTATE, reference id, check, count, next automatic
attempt, whether it waits for an administrator, applied time) and the actions
`cancel_apply` and `retry_apply` with unavailable reasons `apply_not_waiting` and
`apply_nothing_to_retry`.

The upgrade page shows an "Applying the update" section with `UpgradeApplyPanel.vue`: the
state, the failure in fixed copy for each kind, the precondition line ("The final check
found ... in `<reference>` (`<n>` in total) ..."), the database error code, the attempt
count, and the Cancel and Retry buttons. Apply actions appear in the general action list
only when unavailable, with their explanation.

## Safeguards

- The runner re-checks the backup evidence and the reconcile state itself in the same
  transaction that locks the record; the page's assessment is advice.
- Upgrade maintenance holds advisory lock 2024 exclusively while it serves, so no runner
  is applying beside it; a `running` record it reads is an interrupted attempt.
- Gate and record transactions are bounded (5 s statements, 3 s locks); the file keeps the
  per-file budget (5 s lock, 90 s statement and transaction).
- No packaged file is gated, so the shipped set never reaches the gate (pinned by tests).
