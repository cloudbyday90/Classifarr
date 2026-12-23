# System Health API

Monitor all connected services in real-time with comprehensive health endpoints. The System Health API provides detailed status information, trend indicators, and Kubernetes-compatible probes.

**Version:** v0.41.0-alpha adds trend indicators and enhanced service monitoring.

---

## Table of Contents

1. [Overview](#overview)
2. [Endpoints](#endpoints)
3. [Service Status Values](#service-status-values)
4. [Trend Indicators](#trend-indicators)
5. [Response Fields](#response-fields)
6. [Kubernetes Probes](#kubernetes-probes)
7. [Examples](#examples)

---

## Overview

Overlapping checks share one in-flight observation per service. A reset fences
older completions, and accepted changes invalidate the detailed-health cache.
Before a configuration-dependent result is accepted, its saved configuration is
re-read once. Changed content yields unknown with `configuration_validation` /
`configuration_changed` and Refresh guidance, without stale instance details or
image-service alerts. No immediate retry or transport cancellation is implied.
While the heartbeat is running, completed configuration-dependent observations
are revalidated in the background, with two concurrent database reads at most and
30 seconds between completed cycles. Changed content yields unknown with
`configuration_reconciliation` / `configuration_changed`; the original check and
last-success times remain historical. Failed reads also invalidate the result.
No provider probe or retry is triggered by reconciliation. Successful and failed
provider observations are both covered; saving corrected credentials retires an
earlier authentication failure. This is eventual cross-process detection, not
instantaneous post-save notification; read latency
and scheduling add delay. Stopping the heartbeat stops future cycles. See the
[completion design](../architecture/health-completion-fencing-design.md) and
[cache reconciliation design](../architecture/health-cache-reconciliation-design.md).

Radarr, Sonarr, TMDb, OMDb, Tavily, AI, media-server and image-embedding checks use explicit reviewed
configuration projections. Usage counters, quota reset dates and unrelated cache
timestamps do not invalidate those observations. Credentials, credential lifecycle,
transport settings, OMDb's configured daily limit, displayed identity and active selection remain covered where
applicable. Ollama captures the active legacy host/port before the AI-row fallback
in one query, without using a singleton's cached endpoint. See the
[dependency contract](../architecture/health-configuration-dependencies-design.md).

Connection-test helpers must explicitly return `success: true`; a resolved false
result is disconnected, and a malformed result is unknown. Last success is not
advanced on either failure. AI cloud settings report `configured`, not `connected`,
without generating content or claiming authentication was tested. Ollama lists
models only; this does not prove generation readiness. Media-server checks send
the current saved API key to the authenticated information endpoint and validate
the response shape. New AI/media reads reject redirects, retain TLS verification,
cap decoded responses at 1 MiB and have a 10-second deadline. Arr health uses a
single v3 system-status read, not the richer settings connection test. It validates
version/application identity, preserves base paths and explicit saved TLS settings,
and limits the deadline to ten seconds or a shorter positive saved timeout.
TMDb validates configuration data with a five-second deadline. OMDb reuses its
payload classifier with a ten-second deadline and preserves quota/auth reasons.
Both use fixed HTTPS endpoints, reject redirects and cap decoded bodies at 1 MiB.
System-page OMDb health requests now reserve one local daily credit and share durable
pacing with lookups and credential recovery. No provider request is sent when
admission fails, and skipped checks do not advance last-success history. The
heartbeat and freshness policy are unchanged. Cached OMDb summary reads and
configuration reconciliation never reserve credits. Explicit settings tests with
potentially unsaved credentials and the legacy queue SSL-recovery probe remain
outside this System-health boundary; separate databases sharing one API key do
not share the local budget.

`request_admission` diagnostics are unknown, not proof of a provider outage:
`local_quota_exhausted`, `provider_wait`, `credentials_rejected`,
`configuration_changed`, `admission_configuration_invalid` and
`admission_unavailable`. They include fixed, actionable guidance and preserve
last-success history. Correcting the saved daily limit or credentials retires an
obsolete admission diagnosis without sending a provider request. See the
[OMDb admission design](../architecture/omdb-health-admission-design.md).

`connection_configuration` diagnostics include `endpoint_invalid` and
`provider_unsupported`, plus `configuration_invalid` for incomplete Arr settings.
`connection_probe` includes `response_invalid`,
`response_too_large` and `check_cancelled`; each is unknown rather than a confirmed
outage. Disconnected probes expose `connection_failed`, `authentication_failed`,
`connection_timeout`, `rate_limited` or `quota_exhausted` with fixed safe guidance.
Raw provider errors, bodies and credentials are not returned. Rich settings-test
helpers remain separate and unchanged. See the
[adapter design](../architecture/health-provider-adapters-design.md) and
[bounded metadata health design](../architecture/bounded-metadata-health-design.md).

Configuration lookup failures are **unknown**, not absent configuration or proof
that a provider is down. Affected observations include a fixed safe `error` and
`failure: { stage, code }`, along with the completed attempt's `lastCheck` and
retained `lastSuccessfulCheck`. `configuration_read` codes distinguish unavailable
database, missing schema, access refusal, cancellation, invalid result and unknown
read failure. Unexpected check failures use `health_check` / `health_check_failed`.
The System page shows the code, stage and UTC check reference. Raw SQL exceptions
and credentials are not included. Console diagnostics record the same bounded
context on transitions, without attempting another database write.

Successful empty/disabled configuration reads remain inactive. Normal future
checks clear failures on recovery; no immediate retry or credential replacement
is triggered. `/health/services` includes an unknown Radarr/Sonarr group when its
membership could not be read, rather than silently omitting it. The cached `/health`
details retain this diagnostic too; raw database readiness and HTTP codes are
unchanged. These fields are additive and may be absent on older servers.

The System Health API provides:

- **Real-time monitoring** of all connected services
- **Trend indicators** showing improving/degrading/stable health
- **Last successful check** tracking for reliability analysis
- **Latency monitoring** with historical comparison
- **Kubernetes-compatible** liveness and readiness probes
- **Auto-refresh** support for dashboards

### Authentication

- **Liveness/Readiness probes:** No authentication required
- **All other health endpoints:** Require JWT token or API key

---

## Endpoints

### GET /api/system/status

Authenticated application/database version and startup observations. The existing
`pgvector` fields (`build`, `selectedVariant`, `cpuAvx`, `cpuAvx2`, `lastChecked`)
remain available. Its additive `selection` object contains `status` and `report`.
`GET /api/rag/status` exposes the same object as `pgvectorSelection`, alongside
its existing flat pgvector fields. No new mutation endpoint is introduced.

`postgres` describes the PostgreSQL server Classifarr is connected to, next to
the existing display string `postgresVersion`:

```json
{
  "postgresVersion": "18.7",
  "postgres": { "versionNum": 180007, "major": 18, "minimumMajor": 18, "supported": true }
}
```

`versionNum` is the server's `server_version_num`. `supported` is `true` when
`major` is at least `minimumMajor`; there is no upper bound. `postgres` is `null`
when the version cannot be read; the rest of the response is unaffected. When
`supported` is `false`, System Information shows a warning and Command Center
shows one alert linking to it. See
[PostgreSQL version compatibility](../POSTGRESQL.md#minimum-postgresql-version).

| Selection status | Meaning |
| --- | --- |
| `current_process` | Reporter and database-start time match this reader; legacy settings agree |
| `other_process` | Another application process or an earlier run saved the report |
| `database_changed` | Database-start time differs from the saved report |
| `settings_changed` | Legacy selection settings no longer agree with the report |
| `unavailable` | Database context or settings could not be read |
| `legacy` | No detailed report was saved |
| `invalid` | Unsupported, malformed, oversized or inconsistent report |

A validated version-1 `report` contains `reporterId` (opaque application-run UUID),
`recordedAt`, `selectedAt`, `databaseStartedAt` (UTC timestamps; the latter two
are nullable when unknown), `databaseScope` (`embedded_entrypoint` or `unverified`), `reason`,
`selectedVariant`, `build`, `cpuAvx` and `cpuAvx2`. Missing/invalid reports are
`null`. No hostnames, paths, connection strings or credentials are included.
Database lookup failure still returns `pgvector: null` from system status.

This is a bounded latest observation, not loaded-binary verification, an ownership
lease, a health result or tamper-proof evidence. Only a current embedded report
can support specific staging guidance. Older servers may omit it entirely.
See the [design and reason policy](../architecture/pgvector-startup-report-design.md).

System Information shows compact pgvector version, build, selected optimization
and CPU-support facts, outside the service-health totals. Internal report references,
timestamps and explanatory paragraphs are not rendered in this card. Only current
embedded evidence supports selection/CPU values; otherwise they show Unknown. A
confirmed CPU mismatch retains a short warning. Database connectivity and RAG
catalog/index readiness remain separate checks. Neither these facts nor catalog
presence proves which native binary a database session loaded. The API diagnostics
above are unchanged. See the
[presentation design](../architecture/system-information-simplification-design.md)
and [compatibility/health separation design](../architecture/pgvector-health-separation-design.md).

### GET /api/upgrade/status

Served only in [upgrade maintenance mode](../migrations.md#upgrade-maintenance-mode),
where it is the one API path besides sign-in and `GET /api/setup/status` that is
not answered with 503 `UPGRADE_MAINTENANCE_ACTIVE`. The upgrade maintenance page
polls it every 10 seconds.

**Authentication:** An administrator access session (sign-in cookie or bearer
token). API keys, refresh tokens and scoped tokens are refused with 403, and no
session is 401. Without an administrator in the database the route answers 503
`UPGRADE_SIGN_IN_UNAVAILABLE`, as sign-in does. Query parameters are refused with
400. Responses are `Cache-Control: no-store`, and each client is limited to 20
requests a minute (429).

**Success Response (200):**
```json
{
  "mode": "upgrade",
  "state": "held",
  "reasons": [
    { "id": "postgres_version_unsupported",
      "postgres": { "versionNum": 170004, "major": 17, "minimumMajor": 18, "supported": false } }
  ],
  "heldBefore": "20261211_120000_example.sql",
  "steps": [
    { "id": "reconcile", "status": "running", "progress": { "done": 400, "total": 1000 },
      "updatedAt": "2026-12-11T11:59:30.000Z", "lastError": null },
    { "id": "backup", "status": "pending", "progress": null, "updatedAt": null, "lastError": null },
    { "id": "verify", "status": "pending", "progress": null, "updatedAt": null, "lastError": null },
    { "id": "apply", "status": "pending", "progress": null, "updatedAt": null, "lastError": null }
  ],
  "progress": { "stepsComplete": 0, "stepsTotal": 4 },
  "lastError": null,
  "work": [
    { "workKind": "key_backfill", "workKey": "media_items.id", "domain": "media", "mode": "fill_own_uid",
      "status": "running", "rowsTotal": 1000, "rowsDone": 400, "rowsUnresolved": 0, "reasonId": null,
      "attempts": 0, "revision": 3, "verifiedAt": null, "startedAt": "2026-12-11T11:59:00.000Z",
      "updatedAt": "2026-12-11T11:59:30.000Z", "completedAt": null, "enrolled": true, "saved": true,
      "actions": { "pause": true, "resume": false } }
  ],
  "backup": null,
  "apply": null,
  "actions": [
    { "id": "cancel", "available": false, "unavailableReason": "nothing_running" },
    { "id": "retry", "available": false, "unavailableReason": "nothing_to_retry" },
    { "id": "delete_oldest", "available": false, "unavailableReason": "storage_not_full" },
    { "id": "attest", "available": false, "unavailableReason": "backup_possible" },
    { "id": "cancel_apply", "available": false, "unavailableReason": "apply_not_waiting" },
    { "id": "retry_apply", "available": false, "unavailableReason": "apply_nothing_to_retry" },
    { "id": "pause", "available": true, "unavailableReason": null },
    { "id": "resume", "available": false, "unavailableReason": "nothing_paused" }
  ],
  "rerun": "supervisor",
  "check": {
    "intervalMs": 30000,
    "lastCheckedAt": "2026-12-11T12:00:00.000Z",
    "nextCheckAt": "2026-12-11T12:00:30.000Z",
    "lastFailedAt": null,
    "failure": null
  }
}
```

| Field | Meaning |
| --- | --- |
| `state` | `held`, or `ready` once nothing holds the update and the process is ending so maintenance can run again |
| `reasons[].id` | One of the fixed hold reasons listed in [migrations](../migrations.md#upgrade-maintenance-mode); each has fixed copy in the page. `postgres_version_unsupported` also carries the connected server's `postgres` object, shaped like the one from `GET /api/system/status` |
| `heldBefore` | The first update not applied, `current.sql` for a database without migration history, or `null` |
| `steps[]` | `reconcile`, `backup`, `verify`, `apply`, in order. `status` is `pending`, `running`, `paused`, `complete`, `failed` or `cancelled`; `progress` is `null` or `{ done, total }`; `lastError` is `null` or `{ reasonId, at }` with an [upgrade work reason](#upgrade-work-reasons) for `reconcile`, a [backup reason](#upgrade-backup-reasons) for `backup` and `verify`, or a hold reason for `apply`. The `reconcile` step summarizes `work`; `backup` and `verify` follow the `backup` object; `apply` follows the `apply` object |
| `lastError` | `null` or `{ step, reasonId, at }`: the last problem of the backup or its verification, with a [backup reason](#upgrade-backup-reasons), or else of the `apply` step, with a hold reason |
| `work[]` | Upgrade preparation work, as in [`GET /api/system/upgrade-work`](#get-apisystemupgrade-work). Empty when nothing is enrolled |
| `backup` | `null` unless the next update to apply needs a verified database backup first; then the [backup object](#the-backup-object) |
| `apply` | `null` unless the next update to apply is one that changes existing data; then the [apply object](#the-apply-object) |
| `restore` | The [restore object](#the-restore-object): kept backups taken before an update that can be restored here, the open restore request, a restore in progress and the last result |
| `actions[]` | Administrator actions with `available` and, when unavailable, `unavailableReason`. `cancel`, `retry`, `delete_oldest` and `attest` act on the backup through the [backup routes](#post-apiupgradebackupcancel-retry-delete-oldest-and-attest) (`unavailableReason` `nothing_running`, `nothing_to_retry`, `storage_not_full`, `backup_possible`). `cancel_apply` and `retry_apply` act on the `apply` step through the [apply routes](#post-apiupgradeapplycancel-and-post-apiupgradeapplyretry) (`unavailableReason` `apply_not_waiting`, `apply_nothing_to_retry`). `start_restore`, `cancel_restore` and `retry_restore_records` act on the `restore` object through the [restore routes](#post-apiupgraderestorestart-cancel-and-retry-records). `pause` and `resume` act on one `work` item each, through the routes below |
| `rerun` | `supervisor`: the Docker image runs maintenance once more and starts normally. `restart`: the process ends and the update continues at the next start |
| `check` | The read-only check for a cleared hold: its interval, last success, next run, and `failure: "assessment_failed"` with `lastFailedAt` when the last check could not finish |

The unauthenticated `GET /api/setup/status` in this mode returns only
`{ setupRequired: false, operatingMode: "upgrade", upgradeReasons: [...] }`.

### POST /api/upgrade/work/pause and POST /api/upgrade/work/resume

Served only in upgrade maintenance mode, with the same authentication, 503
`UPGRADE_SIGN_IN_UNAVAILABLE` and `no-store` rules as `GET /api/upgrade/status`.
They also need the CSRF token every `/api` change needs, and each client is
limited to 10 actions a minute (429). The body and the answers are the same as
[the normal runtime routes](#post-apisystemupgrade-workpause-and-post-apisystemupgrade-workresume).
A change starts a check at once, so a resumed item continues without waiting
for the next 30-second check. Once the update is ready the routes answer 409
`UPGRADE_WORK_ACTION_UNAVAILABLE`.

#### The backup object

When the next update to apply is marked as needing a backup, Classifarr backs up the
whole database automatically and verifies the backup before the update continues.
See [migrations](../migrations.md#database-backup-before-an-update).

```json
{
  "workKind": "pre_contract_dump",
  "workKey": "20261211_120000_example.sql",
  "revision": 4,
  "status": "running",
  "phase": "dump",
  "reasonId": null,
  "attempts": 0,
  "maxAttempts": 4,
  "nextAttemptAt": null,
  "bytesWritten": 1572864,
  "databaseBytes": 52428800,
  "elapsedMs": 65000,
  "timeLimitMs": 600000,
  "neededBytes": 1136852582,
  "availableBytes": 21474836480,
  "location": "/app/data/schema-upgrade-backups",
  "evidence": null,
  "oldest": null,
  "attestation": null,
  "confirmationPhrase": "I HAVE A BACKUP",
  "freshnessMinutes": 60
}
```

| Field | Meaning |
| --- | --- |
| `workKey`, `revision` | The update the backup is for, and the revision every backup action must name |
| `status` | `pending` (starts at the next check, or waits until `nextAttemptAt` to retry), `running`, `complete`, `failed` or `cancelled` |
| `phase` | While running: `dump` (writing the backup) or `verify` (reading it back) |
| `reasonId` | `null` or a [backup reason](#upgrade-backup-reasons) |
| `attempts`, `maxAttempts` | Attempts in a row; a transient failure is retried automatically until `maxAttempts` |
| `bytesWritten`, `databaseBytes`, `elapsedMs`, `timeLimitMs` | Live progress while running: bytes written so far, the database size, the time since the start and the limit after which the backup is stopped |
| `neededBytes`, `availableBytes` | Free disk space the backup needs (database size × 1.2 + 1 GiB) and what was free at the last check |
| `location` | The folder the backups are written to |
| `evidence` | `null`, or `{ kind: "dump" or "attestation", id, createdAt }` once the update may continue |
| `oldest` | With `storage_full`: the oldest kept backup, `{ dumpId, createdAt, heldBefore, bytes }`, that `delete_oldest` would remove |
| `attestation` | `null`, or `{ attestedAt, username }` once an administrator confirmed a backup taken by other means |
| `confirmationPhrase` | The exact phrase `attest` needs |
| `freshnessMinutes` | How long a backup, counted from when it finished, or a confirmation stays valid for the update |

#### Upgrade backup reasons

| Reason | Meaning | What happens |
| --- | --- | --- |
| `platform_unsupported`, `pg_dump_missing`, `pg_dump_older_than_server`, `role_cannot_read_all_tables`, `connection_unsupported`, `storage_unavailable` | Classifarr cannot take its own backup on this installation | Checked again at every check; an administrator may confirm a backup taken by other means (`attest`) |
| `space_insufficient` | Not enough free disk space before the start | Starts on its own once enough space is free |
| `storage_full` | Two backups are kept and the oldest belongs to an update applied less than 14 days ago | An administrator may delete the oldest (`delete_oldest`) |
| `no_space_left` | The disk filled up during the backup | Waits for `retry` |
| `dump_timeout` | The backup did not finish within its time limit | Waits for `retry`, or an administrator may confirm a backup taken by other means (`attest`) |
| `dump_failed`, `dump_interrupted`, `verify_list_failed`, `verify_table_count_mismatch`, `verify_read_failed`, `storage_write_failed` | The backup or its verification failed | Retried automatically after 1, 2 and 4 minutes, then waits for `retry` or `attest` |
| `cancelled_by_administrator` | An administrator cancelled the backup | Waits for `retry` |

### POST /api/upgrade/backup/cancel, retry, delete-oldest and attest

`POST /api/upgrade/backup/cancel`, `POST /api/upgrade/backup/retry`,
`POST /api/upgrade/backup/delete-oldest` and `POST /api/upgrade/backup/attest` are
served only in upgrade maintenance mode, with the same authentication, 503
`UPGRADE_SIGN_IN_UNAVAILABLE`, CSRF and `no-store` rules as the pause and resume routes.
Each client is limited to 10 backup actions a minute (429). Query parameters are refused
with 400.

**Body:** exactly `{ "workKind": "pre_contract_dump", "workKey": "<backup.workKey>",
"revision": <backup.revision> }`, plus `"dumpId": "<backup.oldest.dumpId>"` for
`delete-oldest` and `"confirmation": "I HAVE A BACKUP"` for `attest`. Any other field or
shape is 400.

| Route | Available when | Effect |
| --- | --- | --- |
| `cancel` | The backup is pending or running | Stops the backup tool, removes the partial file and answers after it stopped. The update stays held until `retry` |
| `retry` | The backup failed or was cancelled | Starts again with a fresh retry budget |
| `delete-oldest` | The backup waits with `storage_full` | Deletes the named oldest backup (never one for the update about to run). Afterwards the database can no longer be restored to how it was before that earlier update |
| `attest` | Classifarr cannot take its own backup here, or the backup reached its time limit or failed after its automatic retries | Records that the administrator has a current backup taken by other means. It applies to this update and the current schema only, expires after `freshnessMinutes`, and is saved with the administrator and the time in the backup record and the container log |

**Answers:** 200 `{ "accepted": true, "changed": true, "work": {...} }`; a repeated request
for an action already done answers `changed: false`. 409
`UPGRADE_WORK_REVISION_CONFLICT` when the backup changed since it was shown (also when
`delete-oldest` names a backup that is no longer the oldest), 404
`UPGRADE_WORK_NOT_FOUND` when no backup is needed for that update, 409
`UPGRADE_WORK_ACTION_UNAVAILABLE` once the update is ready, and 400
`UPGRADE_BACKUP_CONFIRMATION_REQUIRED` when `confirmation` is not the exact phrase.
`work` is `{ workKind, workKey, status, reasonId, attempts, revision, updatedAt }`. A
change starts a check at once.

#### The apply object

An update that changes existing data is applied only after everything it depends on is
in place: existing records are prepared, a verified backup exists, and nothing else holds
it. Classifarr then applies it in one step that is rolled back completely if it does not
finish. See [migrations](../migrations.md#applying-an-update-that-changes-existing-data).

```json
{
  "workKind": "contract_gate",
  "workKey": "20261211_120000_example.sql",
  "revision": 5,
  "status": "failed",
  "reasonId": "contract_attempt_failed",
  "attempts": 1,
  "maxAttempts": 3,
  "failure": "timeout",
  "sqlstate": "57014",
  "referenceId": null,
  "check": null,
  "count": null,
  "retryAt": "2026-12-11T12:01:00.000Z",
  "waitingForAdministrator": false,
  "updatedAt": "2026-12-11T12:00:00.000Z",
  "appliedAt": null
}
```

| Field | Meaning |
| --- | --- |
| `workKey`, `revision` | The update, and the revision every apply action must name |
| `status` | `pending` (applied once nothing holds it), `failed` (the last attempt did not complete and was rolled back), `cancelled` (an administrator cancelled it) or `complete` |
| `reasonId` | `null`, `contract_precondition_failed`, `contract_attempt_failed` or `operator_confirmation_required` |
| `attempts`, `maxAttempts` | Failed or started attempts since the last `retry_apply`. After `maxAttempts` (3) Classifarr stops trying on its own |
| `failure` | Why the last attempt did not complete: `precondition` (a final check found records that still need preparation), `timeout`, `lock_timeout`, `database_busy`, `connection_lost`, `sql_error`, or `interrupted` (for example by a restart) |
| `sqlstate` | The five-character PostgreSQL error code of the last failure, or `null`. The saved migration report has the details |
| `referenceId`, `check`, `count` | With `failure: "precondition"`: the reference the final check counted (a `table.column` name from the reference manifest), what it counted (`uid_missing`, `reference_uid_missing`, `reference_uid_mismatch` or `reference_orphaned`) and how many. Only values in this fixed form are kept |
| `retryAt` | When the next automatic attempt may start (1 minute after the first failure, 2 minutes after the second), or `null` |
| `waitingForAdministrator` | `true` when only `retry_apply` continues the update: after `maxAttempts` failures, or after `cancel_apply` |
| `appliedAt` | When the update was applied, or `null` |

A failed final check also starts the preparation of existing records again for the
records it names; the update is tried again, without waiting, once that preparation is
complete. Other failures are tried again after `retryAt`.

### POST /api/upgrade/apply/cancel and POST /api/upgrade/apply/retry

Served only in upgrade maintenance mode, with the same authentication, 503
`UPGRADE_SIGN_IN_UNAVAILABLE`, CSRF and `no-store` rules as the pause and resume routes.
Each client is limited to 10 apply actions a minute (429). Query parameters are refused
with 400.

**Body:** exactly `{ "workKind": "contract_gate", "workKey": "<apply.workKey>",
"revision": <apply.revision> }`. Any other field or shape is 400.

| Route | Available when | Effect |
| --- | --- | --- |
| `cancel` | The update waits to be applied, or waits for an automatic retry | Classifarr does not apply it on its own. It stays held with `operator_confirmation_required` until `retry` |
| `retry` | The update failed or was cancelled | Applies it again as soon as nothing else holds it, with a fresh budget of `maxAttempts` |

**Answers:** 200 `{ "accepted": true, "changed": true, "work": {...} }`; a repeated request
for an action already done answers `changed: false`. 409 `UPGRADE_WORK_REVISION_CONFLICT`
when the update changed since it was shown, 404 `UPGRADE_WORK_NOT_FOUND` when the update
named is not the one waiting, and 409 `UPGRADE_WORK_ACTION_UNAVAILABLE` once the update is
ready. `work` is `{ workKind, workKey, status, reasonId, attempts, revision, updatedAt }`. A
change starts a check at once, and the administrator's account is written to the
container log.

#### The restore object

Before an update that changes existing data, Classifarr keeps a verified backup of the
whole database (see [the backup object](#the-backup-object)). The restore puts the
database back to how it was when that backup was taken, for example when an update
must be undone. See [migrations](../migrations.md#restoring-the-backup-taken-before-an-update).

```json
{
  "available": true,
  "unavailableReason": null,
  "location": "/app/data/schema-upgrade-backups",
  "shortIdLength": 8,
  "candidates": [
    { "dumpId": "pcd-20261213T100000Z-0a1b2c3d", "shortId": "0a1b2c3d", "createdAt": "2026-12-13T10:00:00.000Z",
      "bytes": 52428800, "heldBefore": "20261213_000000_example.sql", "revision": 0,
      "space": { "neededBytes": 1199570944, "availableBytes": 21474836480 },
      "target": { "mapAvailable": true, "releases": ["v0.49.6-beta"], "release": "v0.49.6-beta",
        "heldBefore": "20261213_000000_example.sql", "buildRevision": "0123abc" } }
  ],
  "request": null,
  "running": null,
  "result": null,
  "actions": [
    { "id": "start_restore", "available": true, "unavailableReason": null },
    { "id": "cancel_restore", "available": false, "unavailableReason": "nothing_to_cancel" },
    { "id": "retry_restore_records", "available": false, "unavailableReason": "records_saved" }
  ],
  "buildRevision": "4567def"
}
```

| Field | Meaning |
| --- | --- |
| `available`, `unavailableReason` | Whether Classifarr can restore here, and otherwise a [restore reason](#upgrade-restore-reasons) of the first group |
| `candidates[]` | Kept, verified backups taken right before the update now held, before an update already applied, or named by the open request. `shortId` is the last 8 characters of `dumpId`, which the administrator types to confirm; `revision` is the revision of the backup's saved request (0 for none), which `start` names |
| `candidates[].target` | Which Classifarr release matches the restored database: `release` when exactly one published release ends where the backup was taken, otherwise `null`, with `releases` listing any matches. `mapAvailable` is `false` when the image was built without its release list; `buildRevision` is the revision of the image that took the backup |
| `candidates[].space` | Free space the restore needs on the database's disk (database size when the backup was taken × 1.2 + 1 GiB) and what is free. `availableBytes` is `null` when Classifarr cannot see that disk, as with an external database server; the restore is then not refused for space |
| `request` | `null` or the open (or last shown) restore: `status` `pending`, `running`, `complete`, `failed` or `cancelled`, `reasonId`, `unusable` (the backup itself cannot be restored), `origin` (`normal` when asked for on the System page, `upgrade` from this page), `requestedBy`, `requestedAt`, `failedPhase` and the backup's `heldBefore`, `dumpCreatedAt` and `bytes` |
| `running` | `null` or `{ workKey, phase, elapsedMs, timeLimitMs, cancel }`. `phase` is `verify` (the backup is checked again), `restore` (the database is replaced in one transaction) or `records`; `cancel` is `cancel`, `stop_and_roll_back` or `null` |
| `result` | `null` or the last restore of this process: `outcome` `restored` or `unknown`, `heldBefore`, `target` and `recordsSaved` |

A pending, running or failed restore request holds every start with the hold reason
`restore_requested` until it completes or an administrator cancels it. While the
restore runs, sign-in and session renewal answer 503 `UPGRADE_RESTORE_RUNNING`; the
status keeps being served to a signed-in administrator.

#### Upgrade restore reasons

| Reason | Meaning |
| --- | --- |
| `platform_unsupported` | Classifarr restores only from its Linux container image |
| `pg_dump_missing` | The PostgreSQL tools the restore needs are missing |
| `pg_dump_older_than_server` | The PostgreSQL tools are older than the database server |
| `connection_unsupported` | The connection uses settings the tools cannot use |
| `role_cannot_replace_database` | The database account is not a superuser, so it cannot replace the whole database (for example a separate, restricted runtime account) |
| `database_outside_public` | The database holds other schemas, publications or large objects that a restore would leave behind or break |
| `schema_maintenance_external` | Database updates are applied by a separate maintenance process |
| `storage_unavailable` | The backup folder cannot be read or is not private |
| `restore_check_failed` | The check could not run; it runs again shortly |
| `manifest_invalid`, `unverified`, `file_missing`, `length_mismatch`, `hash_mismatch`, `list_failed`, `table_count_mismatch`, `update_not_packaged` | The backup is not usable: its description is damaged, it was never verified, its file is missing, changed or unreadable, it lacks tables, or this image does not package the update it was taken for. Retry does not help |
| `space_insufficient` | There was too little free disk space after the backup was verified, so the restore did not start. The database is unchanged |
| `restore_failed`, `restore_timeout`, `restore_interrupted`, `restore_busy`, `cancelled_by_administrator`, `restore_outcome_unknown` | The restore did not take effect and was rolled back: an error, its time limit, a restart, another task holding the database, an administrator's cancel, or a result that proved unchanged on a later check. The database is unchanged |
| `records_not_saved` | The database was restored, but the restore records could not be saved yet |

### POST /api/upgrade/restore/start, cancel and retry-records

Served only in upgrade maintenance mode, with the same authentication, 503
`UPGRADE_SIGN_IN_UNAVAILABLE`, CSRF and `no-store` rules as the pause and resume routes.
Each client is limited to 6 restore actions a minute (429). Query parameters are refused
with 400.

**Body:** exactly `{ "workKind": "pre_contract_restore", "workKey": "<dumpId>",
"revision": <revision shown> }`, and for `start` also `"confirmation": "<short id>"` (at
most 64 characters; compared without case and surrounding spaces). Any other field or
shape is 400.

| Route | Available when | Effect |
| --- | --- | --- |
| `start` | A backup is offered and nothing is restoring | Saves the request and starts at once: the backup is verified again (manifest, length, SHA-256 and its table list), then the `public` schema is dropped and recreated and the backup is restored into it in one transaction. Retrying a failed restore is a new `start` |
| `cancel` | A request waits or failed, or a restore runs | Withdraws the request, or stops the running verification or restore. A stopped restore is rolled back; the answer comes after both tools are stopped, or after 15 seconds |
| `retry-records` | The database was restored but the records were not saved | Writes the restore row, the cancelled update record and the backup rows again |

**Answers:** 200 `{ "accepted": true, "changed": true, "work": {...} }`; a repeated request
answers `changed: false`. 400 `UPGRADE_RESTORE_CONFIRMATION_REQUIRED` when the typed short
id does not match, 409 `UPGRADE_WORK_REVISION_CONFLICT` when the restore changed since it
was shown, 404 `UPGRADE_WORK_NOT_FOUND` when the backup is not offered, 409
`UPGRADE_RESTORE_SPACE_INSUFFICIENT` when the database's disk has less free space than
the restore needs (`start`, and `request` on the System page), and 409
`UPGRADE_WORK_ACTION_UNAVAILABLE` otherwise. `work` is `{ workKind, workKey, status,
reasonId, attempts, revision, updatedAt }`. The administrator's account and the backup id
are written to the container log and saved in the restore record.

After a restore the database is back to how it was before `heldBefore`, and the update
that followed it is saved as cancelled (`operator_confirmation_required`): the running
image does not apply it again until an administrator selects Retry. To keep the
restored database, start the release named by `target`.
### GET /api/system/upgrade-work

Saved upgrade preparation work. Before some updates, Classifarr prepares
existing records in small background batches: it gives each row its new key,
then copies those keys into the rows that link to it, and checks the result. An
update that needs this work stays held until the work is complete. The System
page shows an **Upgrade preparation** card while there is saved work, and
Command Center shows one alert while any item has failed.

**Authentication:** An administrator access session only. API keys, refresh
tokens, scoped tokens and other roles are refused with 403. Query parameters
are refused with 400. Responses are `Cache-Control: no-store`, and each client
is limited to 20 requests a minute (429).

**Success Response (200):**
```json
{
  "work": [
    { "workKind": "reference_reconcile", "workKey": "classification_log.media_id", "domain": "media",
      "mode": "fill_reference", "status": "failed", "rowsTotal": 5000, "rowsDone": 5000, "rowsUnresolved": 2,
      "reasonId": "unresolved_references", "attempts": 0, "revision": 7,
      "verifiedAt": "2026-12-11T12:00:00.000Z", "startedAt": "2026-12-11T11:00:00.000Z",
      "updatedAt": "2026-12-11T12:00:00.000Z", "completedAt": null, "enrolled": true, "saved": true,
      "actions": { "pause": false, "resume": true } }
  ],
  "step": { "id": "reconcile", "status": "failed", "progress": { "done": 5000, "total": 5000 },
    "updatedAt": "2026-12-11T12:00:00.000Z", "lastError": { "reasonId": "unresolved_references", "at": "2026-12-11T12:00:00.000Z" } }
}
```

| Field | Meaning |
| --- | --- |
| `workKind` | `key_backfill` (a table's new keys) or `reference_reconcile` (links to them) |
| `workKey` | `table.column`; with `workKind`, it names the item |
| `status` | `pending`, `running`, `paused`, `complete`, `failed` or `cancelled` |
| `rowsTotal`, `rowsDone` | Rows the current pass checks and has checked; `rowsTotal` is `null` before the first batch |
| `rowsUnresolved` | Links to rows that no longer exist |
| `reasonId` | `null` or an [upgrade work reason](#upgrade-work-reasons) |
| `attempts` | Failed batches in a row; the fifth stops the item as `failed` |
| `revision` | Changes on every status change; send it with an action |
| `verifiedAt` | When the last check of the whole table ran; `complete` means a check that started after the last change |
| `saved` | `false` for an item that has no saved row yet |
| `actions` | Whether `pause` and `resume` apply now |

At most 500 items are listed. Batches run every 30 seconds, at most 20 batches
of 500 rows within 5 seconds per run, and not while a restore or schema
maintenance holds the database.

#### Upgrade work reasons

| Reason | Meaning |
| --- | --- |
| `database_busy` | A lock or serialization conflict rolled the last batch back; it is retried |
| `batch_timeout` | The last batch hit its time limit and was rolled back; it is retried |
| `database_unavailable` | The connection was lost during the last batch; it is retried |
| `uid_conflict` | The last batch produced a duplicate key and was rolled back; it is retried |
| `batch_failed` | Any other batch failure; it is retried |
| `backfill_ceiling_missing` | The update that should have set up this key backfill did not; applying it again sets it up |
| `unresolved_references` | Rows link to rows that no longer exist, and the link must not dangle; the update stays held |
| `paused_by_administrator` | An administrator paused the item |

### POST /api/system/upgrade-work/pause and POST /api/system/upgrade-work/resume

Pause or resume one item. A paused item stays paused across restarts and keeps
any update that needs it held, with the hold reason `reconcile_paused`. Resume
also restarts a `failed` item. Authentication and response headers are as for
`GET /api/system/upgrade-work`; the CSRF token is required, and each client is
limited to 10 actions a minute (429).

**Request body:** exactly these three fields.

```json
{ "workKind": "key_backfill", "workKey": "media_items.id", "revision": 3 }
```

`revision` is the one the administrator saw. The change applies only while the
item still has that revision, so a late or repeated request can never act on a
newer attempt.

| Answer | Meaning |
| --- | --- |
| 200 `{ "accepted": true, "changed": true, "work": {...} }` | Changed; `work` carries the new revision |
| 200 `{ "accepted": true, "changed": false, "work": {...} }` | Already in the requested state |
| 409 `UPGRADE_WORK_REVISION_CONFLICT` | The item changed since it was shown; `work` is its current state |
| 404 `UPGRADE_WORK_NOT_FOUND` | No such item |
| 400 | Any other body or query parameters |

### GET /api/system/upgrade-readiness

The saved upgrade readiness checks and the backup rehearsal, for the System
page's **Upgrade readiness** card. The checks run five minutes after start and
then every six hours through the scheduler; this endpoint only reads their saved
result. Command Center shows one alert while `blockers` is not empty.

**Authentication:** as for [`GET /api/system/upgrade-work`](#get-apisystemupgrade-work):
an administrator access session only, no query parameters, `Cache-Control:
no-store`, 20 requests a minute.

**Success Response (200):**
```json
{
  "checkedAt": "2026-12-12T06:00:00.000Z",
  "blockers": ["space_insufficient"],
  "items": [
    { "id": "postgres_version", "state": "ok", "reasonId": null, "details": { "serverVersion": "18.4", "minimumMajor": 18 } },
    { "id": "backup_tools", "state": "ok", "reasonId": null, "details": { "pgDumpVersion": "18.4", "serverMajor": 18 } },
    { "id": "table_access", "state": "ok", "reasonId": null, "details": {} },
    { "id": "free_space", "state": "blocked", "reasonId": "space_insufficient",
      "details": { "neededBytes": 3650722201, "availableBytes": 1073741824, "databaseBytes": 2147483648 } },
    { "id": "reconcile", "state": "ok", "reasonId": "nothing_to_prepare", "details": {} },
    { "id": "last_backup", "state": "info", "reasonId": null, "details": { "createdAt": "2026-12-10T08:00:00.000Z" } },
    { "id": "backup_rehearsal", "state": "info", "reasonId": "rehearsal_never_run", "details": {} }
  ],
  "location": "/app/data/schema-upgrade-backups",
  "rehearsal": { "workKind": "upgrade_readiness", "workKey": "backup_rehearsal", "revision": 0, "status": null,
    "reasonId": null, "phase": null, "failedPhase": null, "bytesWritten": null, "databaseBytes": null, "elapsedMs": null,
    "timeLimitMs": null, "durationMs": null, "tableDataEntries": null, "startedAt": null, "completedAt": null,
    "updatedAt": null, "canStart": true, "canCancel": false }
}
```

| Field | Meaning |
| --- | --- |
| `checkedAt` | When the saved checks ran; `null` before the first run |
| `blockers` | Reason ids of the checks with state `blocked` |
| `items[].id` | `postgres_version`, `backup_tools`, `table_access`, `free_space`, `reconcile`, `last_backup`, `backup_rehearsal`, in this order |
| `items[].state` | `ok`, `blocked` (would hold a future update), `notice` (needs a look), `info` (for reference) or `unknown` (not checked yet, or the check could not run) |
| `items[].reasonId` | `null` or a [readiness reason](#upgrade-readiness-reasons) |
| `items[].details` | Numbers and versions only: server and tool versions, byte counts, area counts, or the last backup's or rehearsal's time |
| `location` | The backup folder the rehearsal and update backups use |
| `rehearsal` | The rehearsal's saved status, with live progress while it runs. `status` is `null` (never run), `pending`, `running`, `complete`, `failed` or `cancelled`; `reasonId` is `null` or a [rehearsal reason](#upgrade-readiness-reasons). A rehearsal left `pending` or `running` by a stopped process is shown as `failed` with `rehearsal_interrupted` |

#### Upgrade readiness reasons

| Reason | Meaning |
| --- | --- |
| `postgres_version_unsupported` | Blocks: the server is older than PostgreSQL 18 |
| `pg_dump_missing` | Blocks: the backup tools are missing |
| `pg_dump_older_than_server` | Blocks: the backup tools are older than the server |
| `role_cannot_read_all_tables` | Blocks: the database account cannot read every table, schema or row |
| `space_insufficient` | Blocks: the backup folder has less free space than the database size times 1.2 plus 1 GiB |
| `platform_unsupported` | Notice: backups can only be checked inside the Linux container |
| `connection_unsupported` | Notice: the connection uses settings the backup tools cannot use; an update asks for a backup taken another way |
| `storage_unavailable` | Notice: the backup folder cannot be used |
| `nothing_to_prepare`, `reconcile_complete`, `reconcile_in_progress`, `reconcile_needs_attention` | Record preparation per area: nothing enrolled, all prepared, still running, or paused or failed somewhere |
| `backup_never_taken` | No verified upgrade backup is in the backup folder |
| `rehearsal_never_run` | No rehearsal has run |
| `check_failed` | The check could not run; it runs again at the next check |

A rehearsal that does not complete carries one of the backup reasons
`platform_unsupported`, `pg_dump_missing`, `pg_dump_older_than_server`,
`role_cannot_read_all_tables`, `connection_unsupported`, `storage_unavailable`,
`space_insufficient`, `no_space_left`, `dump_timeout`, `dump_failed`,
`verify_list_failed`, `verify_table_count_mismatch`, `verify_read_failed`,
`storage_write_failed` or `cancelled_by_administrator` (see
[upgrade backup reasons](#upgrade-backup-reasons)), or `maintenance_active` (a
restore or schema maintenance held the database), `rehearsal_interrupted`
(Classifarr stopped during it), `rehearsal_not_admitted` (the scheduler had no
room for it) or `rehearsal_check_failed` (its checks could not run).

### POST /api/system/upgrade-readiness/rehearsal/start and POST /api/system/upgrade-readiness/rehearsal/cancel

Start or cancel a backup rehearsal: a full backup and its verification, run as a
scheduler task and deleted when it finishes. It is never kept, never counts toward
the kept upgrade backups and is never upgrade evidence. It holds the runtime
maintenance lock in shared mode, so a restore or schema maintenance cannot start
under it, and it is bounded by the backup time limit (10 to 60 minutes by database
size). Authentication and response headers are as for the status; the CSRF token
is required, and each client is limited to 10 actions a minute (429).

**Request body:** exactly these three fields; `revision` is the one shown (0 when
no rehearsal has ever run).

```json
{ "workKind": "upgrade_readiness", "workKey": "backup_rehearsal", "revision": 4 }
```

| Answer | Meaning |
| --- | --- |
| 200 `{ "accepted": true, "changed": true, "work": {...} }` | Started (`pending`, then `running`) or cancelled; `work` carries the new revision. Cancel answers after the tool is stopped and its file removed, or after 15 seconds |
| 200 `{ "accepted": true, "changed": false, "work": {...} }` | Start while one is waiting or running, or cancel of a cancelled one: nothing changed |
| 409 `UPGRADE_REHEARSAL_REVISION_CONFLICT` | The rehearsal changed since it was shown; `work` is its current state |
| 404 `UPGRADE_REHEARSAL_NOT_FOUND` | Cancel when no rehearsal ever ran |
| 400 | Any other body or query parameters |

### GET /api/system/upgrade-restore

The System page's **Restore the pre-update backup** card. It lists kept,
verified backups taken before an update that was applied in the last 14 days. Nothing
is restored in the normal runtime: an administrator saves a restore request and
confirms a restart, and the restore runs in upgrade maintenance at the next start.

**Authentication:** as for [`GET /api/system/upgrade-work`](#get-apisystemupgrade-work):
an administrator access session only, no query parameters, `Cache-Control:
no-store`, 20 requests a minute.

**Success Response (200):**
```json
{
  "available": true,
  "unavailableReason": null,
  "location": "/app/data/schema-upgrade-backups",
  "offerDays": 14,
  "shortIdLength": 8,
  "candidates": [
    { "dumpId": "pcd-20261213T100000Z-0a1b2c3d", "shortId": "0a1b2c3d", "createdAt": "2026-12-13T10:00:00.000Z",
      "bytes": 52428800, "heldBefore": "20261213_000000_example.sql", "appliedAt": "2026-12-13T10:05:00.000Z",
      "space": { "neededBytes": 1199570944, "availableBytes": 21474836480 },
      "revision": 0, "target": { "mapAvailable": true, "releases": ["v0.49.6-beta"], "release": "v0.49.6-beta",
        "heldBefore": "20261213_000000_example.sql", "buildRevision": "0123abc" } }
  ],
  "request": null,
  "restarting": false,
  "actions": [
    { "id": "request_restore", "available": true, "unavailableReason": null },
    { "id": "restart_to_restore", "available": false, "unavailableReason": "nothing_requested" },
    { "id": "cancel_restore", "available": false, "unavailableReason": "nothing_requested" }
  ]
}
```

Fields are as in [the restore object](#the-restore-object), plus `appliedAt` (when the
update was applied), `offerDays` and `restarting` (a confirmed restart is under way).
`request` is the open request: `pending`, or `failed` after a restore that did not take
effect. Where Classifarr cannot restore, `available` is `false` with a
[restore reason](#upgrade-restore-reasons); installations whose database updates are
applied by a separate maintenance process report `schema_maintenance_external`.

### POST /api/system/upgrade-restore/request, restart and cancel

Authentication and response headers are as for the status; the CSRF token is required,
and each client is limited to 6 actions a minute (429).

**Body:** exactly `{ "workKind": "pre_contract_restore", "workKey": "<dumpId>",
"revision": <revision shown> }`, and for `request` also `"confirmation": "<short id>"`.

| Route | Effect |
| --- | --- |
| `request` | Saves a `pending` restore request after the typed short id. From then on every start holds in upgrade maintenance with `restore_requested`, where the restore runs on its own |
| `restart` | For the `pending` request at the revision shown: answers `{ ..., "restart": { "exitCode": 84 } }`, then ends Classifarr through its normal graceful shutdown. The container's restart policy starts it again, now in upgrade maintenance |
| `cancel` | Withdraws a `pending` or `failed` request |

Answers and error codes are as for [the upgrade maintenance restore routes](#post-apiupgraderestorestart-cancel-and-retry-records).
---

### GET /api/system/health

Get database-focused readiness with a service breakdown. Its top-level `status`
and HTTP result are not an aggregate of optional services. Use the detailed
services endpoint below for that summary; liveness/readiness semantics are unchanged.

Raw top-level service values and `details.*.status` are retained for compatibility.
For current operational health, consume `details.*.effectiveStatus` and `freshness`:
`observedStatus` is the normalized last reported result, not necessarily current.
The same metadata is included on individual Radarr/Sonarr instances.
The example abbreviates service rows and repeated freshness metadata.

**Authentication:** Required (API Key or JWT)

**Query Parameters:**

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `refresh` | boolean | `false` | Force fresh health checks (bypasses cache) |

**Success Response (200):**
```json
{
  "status": "healthy",
  "version": "0.41.0-alpha",
  "uptime": 3600,
  "database": "connected",
  "mediaServer": "connected",
  "radarr": "connected",
  "sonarr": "connected",
  "ollama": "not_configured",
  "tmdb": "connected",
  "omdb": "connected",
  "discordBot": "not_configured",
  "tavily": "not_configured",
  "queueWorker": "healthy",
  "details": {
    "database": {
      "status": "connected",
      "responseTime": 5,
      "lastCheck": "2026-02-01T12:00:00Z",
      "observedStatus": "healthy",
      "effectiveStatus": "healthy",
      "freshness": {
        "state": "fresh",
        "reason": "within_budget",
        "checkedAt": "2026-02-01T12:00:00.000Z",
        "ageMs": 0,
        "maxAgeMs": 930000,
        "expiresAt": "2026-02-01T12:15:30.000Z"
      }
    },
    "mediaServer": {
      "status": "connected",
      "type": "Plex",
      "responseTime": 120,
      "lastCheck": "2026-02-01T12:00:00Z"
    }
  },
  "freshnessPolicy": {
    "evaluatedAt": "2026-02-01T12:00:00.000Z",
    "intervalMs": 900000,
    "graceMs": 30000,
    "maxAgeMs": 930000,
    "heartbeatActive": true
  },
  "timestamp": "2026-02-01T12:00:00Z"
}
```

**Error Response (503):**
```json
{
  "status": "unhealthy",
  "error": "Database connection failed",
  "timestamp": "2026-02-01T12:00:00Z"
}
```

**Example:**
```bash
# Get cached health status
curl -X GET http://localhost:21324/api/system/health \
  -H "X-API-Key: clf_your_key"

# Force fresh health checks
curl -X GET "http://localhost:21324/api/system/health?refresh=true" \
  -H "X-API-Key: clf_your_key"
```

---

### GET /api/system/health/services

Get detailed effective service health with latency and observation freshness.
The example below abbreviates repeated per-service freshness metadata after the
first row; every row includes it in the actual response.

**Authentication:** Required (API Key or JWT)

**Success Response (200):**
```json
{
  "overall": "degraded",
  "services": [
    {
      "name": "PostgreSQL",
      "status": "healthy",
      "latency": 5,
      "observedStatus": "healthy",
      "effectiveStatus": "healthy",
      "freshness": {
        "state": "fresh",
        "reason": "within_budget",
        "checkedAt": "2026-02-01T12:00:00.000Z",
        "ageMs": 0,
        "maxAgeMs": 930000,
        "expiresAt": "2026-02-01T12:15:30.000Z"
      },
      "timestamp": "2026-02-01T12:00:00Z"
    },
    {
      "name": "Plex",
      "status": "healthy",
      "latency": 120,
      "timestamp": "2026-02-01T12:00:00Z"
    },
    {
      "name": "Radarr (4K Movies)",
      "status": "healthy",
      "latency": 85,
      "timestamp": "2026-02-01T12:00:00Z"
    },
    {
      "name": "Sonarr (TV Shows)",
      "status": "degraded",
      "latency": 450,
      "error": "High latency detected",
      "timestamp": "2026-02-01T12:00:00Z"
    }
  ],
  "summary": {
    "total": 4,
    "active": 4,
    "healthy": 3,
    "failed": 0,
    "degraded": 1,
    "unknown": 0,
    "disabled": 0,
    "notConfigured": 0,
    "unhealthy": 1
  },
  "freshnessPolicy": {
    "evaluatedAt": "2026-02-01T12:00:00.000Z",
    "intervalMs": 900000,
    "graceMs": 30000,
    "maxAgeMs": 930000,
    "heartbeatActive": true
  },
  "timestamp": "2026-02-01T12:00:00Z"
}
```

**Response Fields:**

| Field | Type | Description |
|-------|------|-------------|
| `overall` | string | Returned service observations: `healthy`, `degraded`, `unhealthy`, `unknown` |
| `services[]` | array | Array of service health objects |
| `services[].name` | string | Service display name (e.g., "Plex", "Radarr (4K Movies)") |
| `services[].status` | string | Effective health; unknown for expired/unverifiable active observations |
| `services[].observedStatus` | string | Normalized last reported result, retained even when expired |
| `services[].effectiveStatus` | string | Same value as `status` on this endpoint |
| `services[].freshness` | object | Server-evaluated observation state, time, age and deadline |
| `freshnessPolicy` | object | Evaluation time, actual interval, grace, budget and heartbeat-active flag |
| `services[].latency` | integer | Response time in milliseconds |
| `services[].timestamp` | string | ISO timestamp of this health check |
| `services[].error` | string | Last reported error, if any; can be historical when effective status is unknown |
| `summary.total` | integer | Total number of services |
| `summary.healthy` | integer | Number of healthy services |
| `summary.unhealthy` | integer | Number of unhealthy/degraded services |
| `summary.active` | integer | Total excluding explicitly disabled/not-configured rows; includes unknown rows |
| `summary.failed` | integer | Unhealthy rows, excluding degraded rows |
| `summary.degraded` | integer | Degraded rows |
| `summary.unknown` | integer | Unknown, missing or unsupported statuses |
| `summary.disabled` | integer | Explicitly disabled rows |
| `summary.notConfigured` | integer | Explicitly not-configured rows |

Aggregation precedence is unhealthy, degraded, unknown, then healthy. Healthy
requires at least one active row and every active row to report healthy. Empty
and inactive-only lists are unknown, not healthy. `summary.unhealthy` now counts
`failed + degraded`; previously it counted every non-healthy row, including
unknown/inactive states. Consumers that need unresolved observations must also
check `summary.unknown` or `overall`, not just `summary.unhealthy`.

Freshness is computed from each completed `lastCheck` (queue: `timestamp`), never
the last success, group completion, response receipt or HTTP cache TTL. The budget
is the configured heartbeat interval plus 30 seconds; equality with its deadline
is stale. Missing, invalid or future check times produce unknown. Fresh failures
remain unhealthy; expired failures retain their observed result but become unknown.
Explicit disabled/not-configured rows stay inactive. States are `fresh`, `stale`,
`unknown` and `inactive`; reasons include `within_budget`, `check_overdue`,
`check_time_missing`, `check_time_invalid`, `check_time_future` and
`inactive_configuration`. A recent group with incomplete instance observations
and no current fault is unknown with reason `instance_checks_incomplete`; its
group timestamp alone cannot make old instance results current. Time values are
UTC; unknown age/time is null.

`GET /api/system/heartbeat` also returns `freshnessPolicy` alongside `active`.
Stopping the heartbeat preserves its interval and cached observations; they expire
normally. `POST /api/system/heartbeat/start` accepts whole-number `intervalMinutes`
from 1 through 1,440, defaults an omitted value to 15 and rejects malformed values
with HTTP 400 before starting any checks. The System page uses its existing poll
to display the server's assessment; an older backend without metadata is unknown.
Freshness projection adds no network calls or recovery jobs. Existing forced
refresh and detailed-endpoint cache-miss behavior is unchanged. See the
[freshness design](../architecture/health-observation-freshness-design.md).

Counts describe the returned rows, not a complete installation inventory. The
existing endpoint filters out some unconfigured services and disabled RAG and
expands Radarr/Sonarr instances. The System page instead presents fixed service
categories, so its denominator may differ while following the same status policy.

The System page labels its response receipt time separately from individual
probe times. Failed polling or forced refresh makes its summary unavailable
and labels retained cards as last received results. Receipt time is not proof
of a new check: responses may contain cached service observations. This change
does not impose a new cache-age threshold or change probe cadence.

**Example:**
```bash
curl -X GET http://localhost:21324/api/system/health/services \
  -H "X-API-Key: clf_your_key"
```

---

### GET /api/system/health/live

Liveness probe for Kubernetes/Docker health checks.

**Authentication:** Not required (public endpoint)

**Success Response (200):**
```json
{
  "status": "alive",
  "timestamp": "2026-02-01T12:00:00Z"
}
```

**Usage:**

This endpoint is designed for container orchestration platforms to verify the application is running.

**Docker Compose:**
```yaml
services:
  classifarr:
    image: cloudbyday90/classifarr:latest
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:21324/api/system/health/live"]
      interval: 30s
      timeout: 10s
      retries: 3
      start_period: 60s
```

**Kubernetes:**
```yaml
livenessProbe:
  httpGet:
    path: /api/system/health/live
    port: 21324
  initialDelaySeconds: 60
  periodSeconds: 30
  timeoutSeconds: 10
  failureThreshold: 3
```

**Example:**
```bash
curl -X GET http://localhost:21324/api/system/health/live
```

---

### GET /api/system/health/ready

Readiness probe for Kubernetes/Docker to determine if the service can handle traffic.

**Authentication:** Not required (public endpoint)

**Success Response (200):**
```json
{
  "status": "ready",
  "database": "connected",
  "timestamp": "2026-02-01T12:00:00Z"
}
```

**Not Ready Response (503):**
```json
{
  "status": "not_ready",
  "database": "disconnected",
  "timestamp": "2026-02-01T12:00:00Z"
}
```

**Usage:**

This endpoint checks if the database is connected. Use this for readiness probes to prevent traffic from being routed to an instance that isn't ready.

**Kubernetes:**
```yaml
readinessProbe:
  httpGet:
    path: /api/system/health/ready
    port: 21324
  initialDelaySeconds: 30
  periodSeconds: 10
  timeoutSeconds: 5
  failureThreshold: 3
```

**Example:**
```bash
curl -X GET http://localhost:21324/api/system/health/ready
```

---

### POST /api/system/health/refresh

Force refresh all health checks immediately (bypasses cache).

**Authentication:** Required (API Key or JWT)

**Success Response (200):**
```json
{
  "success": true,
  "health": {
    "database": { "status": "connected", "responseTime": 5 },
    "mediaServer": { "status": "connected", "responseTime": 120 }
  }
}
```

**Error Response (500):**
```json
{
  "error": "Failed to refresh health checks"
}
```

**Example:**
```bash
curl -X POST http://localhost:21324/api/system/health/refresh \
  -H "X-API-Key: clf_your_key"
```

---

## Service Status Values

All services report one of these status values:

| Status | Description | Color | Icon |
|--------|-------------|-------|------|
| `healthy` | Service is fully operational | Green | ✅ |
| `degraded` | Service is functioning but with issues (high latency, partial failures) | Yellow | ⚠️ |
| `unhealthy` | Service is not functioning | Red | ❌ |
| `not_configured` | Service is not set up | Gray | ⚙️ |
| `disabled` | Service is explicitly disabled | Gray | ⏸️ |
| `unknown` | Status cannot be determined | Gray | ❓ |

### Status Mapping

The system maps internal service states to these standard statuses:

```javascript
// From service check results:
'healthy' | 'connected' | 'available' → 'healthy'
'partial' | 'degraded' | 'configured' | 'circuit_open' → 'degraded'
'unhealthy' | 'error' | 'disconnected' | 'unavailable' → 'unhealthy'
'not configured' | 'not_configured' → 'not_configured'
'disabled' → 'disabled'
// Any missing, malformed or unsupported value becomes 'unknown'.
```

---

## Trend Indicators

**New in v0.41.0-alpha:** Trend indicators show whether service health is improving, degrading, or stable.

### Trend Values

| Trend | Symbol | Description |
|-------|--------|-------------|
| `improving` | ↗️ | Service health is getting better |
| `degrading` | ↘️ | Service health is getting worse |
| `stable` | → | No significant changes |

### Trend Calculation

Trends are calculated by comparing:

1. **Current status** vs. **Previous status**
2. **Current latency** vs. **Previous latency**

**Improving:**
- Status changed from `unhealthy` → `degraded` or `healthy`
- Status changed from `degraded` → `healthy`
- Latency decreased by more than 20%

**Degrading:**
- Status changed from `healthy` → `degraded` or `unhealthy`
- Status changed from `degraded` → `unhealthy`
- Latency increased by more than 20%

**Stable:**
- Status unchanged and latency variation < 20%
- No previous data available (first check)

### Example Trend Scenarios

**Scenario 1: Service Recovering**
```json
{
  "name": "Plex",
  "status": "healthy",
  "latency": 100,
  "previousStatus": "degraded",
  "previousResponseTime": 500,
  "trend": "improving"
}
```

**Scenario 2: Service Degrading**
```json
{
  "name": "Radarr",
  "status": "degraded",
  "latency": 2000,
  "previousStatus": "healthy",
  "previousResponseTime": 150,
  "trend": "degrading"
}
```

**Scenario 3: Stable Service**
```json
{
  "name": "PostgreSQL",
  "status": "healthy",
  "latency": 5,
  "previousStatus": "healthy",
  "previousResponseTime": 6,
  "trend": "stable"
}
```

---

## Response Fields

### New Fields in v0.41.0-alpha

The following fields were added to track service health over time:

#### lastSuccessfulCheck

**Type:** ISO 8601 timestamp (string)

**Description:** When the service was last confirmed healthy. This helps identify:
- How long a service has been down
- Reliability of services over time
- Whether a service has ever been healthy

**Example:**
```json
{
  "name": "Radarr",
  "status": "unhealthy",
  "lastSuccessfulCheck": "2026-02-01T10:30:00Z",
  "timestamp": "2026-02-01T12:00:00Z"
}
```
*Service has been down for 1.5 hours*

#### previousStatus

**Type:** string (service status value)

**Description:** The status from the previous health check, used to calculate trends.

#### previousResponseTime

**Type:** integer (milliseconds)

**Description:** The latency from the previous health check, used to detect performance degradation.

#### trend

**Type:** string (`improving`, `degrading`, `stable`)

**Description:** Indicates whether service health is getting better, worse, or staying the same.

---

## Kubernetes Probes

### Complete Configuration Example

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: classifarr
spec:
  replicas: 1
  selector:
    matchLabels:
      app: classifarr
  template:
    metadata:
      labels:
        app: classifarr
    spec:
      containers:
      - name: classifarr
        image: cloudbyday90/classifarr:latest
        ports:
        - containerPort: 21324
          name: http
        
        # Liveness probe - restart if unhealthy
        livenessProbe:
          httpGet:
            path: /api/system/health/live
            port: 21324
            scheme: HTTP
          initialDelaySeconds: 60
          periodSeconds: 30
          timeoutSeconds: 10
          successThreshold: 1
          failureThreshold: 3
        
        # Readiness probe - remove from service if not ready
        readinessProbe:
          httpGet:
            path: /api/system/health/ready
            port: 21324
            scheme: HTTP
          initialDelaySeconds: 30
          periodSeconds: 10
          timeoutSeconds: 5
          successThreshold: 1
          failureThreshold: 3
        
        # Startup probe - allow extra time for initialization
        startupProbe:
          httpGet:
            path: /api/system/health/live
            port: 21324
            scheme: HTTP
          initialDelaySeconds: 10
          periodSeconds: 10
          timeoutSeconds: 5
          successThreshold: 1
          failureThreshold: 30  # 30 * 10s = 5 minutes for startup
        
        resources:
          requests:
            memory: "512Mi"
            cpu: "250m"
          limits:
            memory: "2Gi"
            cpu: "1000m"
```

---

## Examples

### Monitor Service Health (JavaScript)

```javascript
const CLASSIFARR_URL = 'http://localhost:21324';
const API_KEY = process.env.CLASSIFARR_API_KEY;

async function checkHealth() {
  const response = await fetch(`${CLASSIFARR_URL}/api/system/health/services`, {
    headers: {
      'X-API-Key': API_KEY
    }
  });
  
  const data = await response.json();
  
  // Check overall health
  if (data.overall !== 'healthy') {
    console.warn('System is unhealthy!');
  }
  
  // Find degrading services
  const degrading = data.services.filter(s => s.trend === 'degrading');
  if (degrading.length > 0) {
    console.warn('Services degrading:', degrading.map(s => s.name));
  }
  
  // Alert on high latency
  data.services.forEach(service => {
    if (service.latency > 1000) {
      console.warn(`High latency on ${service.name}: ${service.latency}ms`);
    }
  });
  
  return data;
}

// Poll health every 30 seconds
setInterval(checkHealth, 30000);
```

### Monitor Service Health (Python)

```python
import requests
import time
from datetime import datetime, timedelta

CLASSIFARR_URL = 'http://localhost:21324'
API_KEY = os.environ['CLASSIFARR_API_KEY']

def check_health():
    """Check system health and alert on issues"""
    response = requests.get(
        f'{CLASSIFARR_URL}/api/system/health/services',
        headers={'X-API-Key': API_KEY}
    )
    response.raise_for_status()
    data = response.json()
    
    # Check overall health
    if data['overall'] != 'healthy':
        print(f'⚠️  System is {data["overall"]}')
    
    # Analyze each service
    for service in data['services']:
        # Alert on degrading services
        if service['trend'] == 'degrading':
            print(f'↘️  {service["name"]} is degrading')
        
        # Alert on unhealthy services
        if service['status'] in ['unhealthy', 'degraded']:
            last_success = service.get('lastSuccessfulCheck')
            if last_success:
                down_since = datetime.fromisoformat(last_success.replace('Z', '+00:00'))
                duration = datetime.now(down_since.tzinfo) - down_since
                print(f'❌ {service["name"]} has been down for {duration}')
            else:
                print(f'❌ {service["name"]} is {service["status"]}')
    
    return data

# Monitor continuously
while True:
    try:
        check_health()
    except Exception as e:
        print(f'Health check failed: {e}')
    
    time.sleep(30)
```

### Dashboard Auto-Refresh

```javascript
// Dashboard component with auto-refresh
function HealthDashboard() {
  const [services, setServices] = useState([]);
  const [loading, setLoading] = useState(true);
  
  useEffect(() => {
    async function fetchHealth() {
      try {
        const response = await fetch('/api/system/health/services', {
          headers: { 'X-API-Key': API_KEY }
        });
        const data = await response.json();
        setServices(data.services);
      } catch (error) {
        console.error('Health check failed:', error);
      } finally {
        setLoading(false);
      }
    }
    
    // Initial fetch
    fetchHealth();
    
    // Auto-refresh every 30 seconds
    const interval = setInterval(fetchHealth, 30000);
    
    return () => clearInterval(interval);
  }, []);
  
  if (loading) return <div>Loading...</div>;
  
  return (
    <div className="health-dashboard">
      {services.map(service => (
        <ServiceCard
          key={service.name}
          name={service.name}
          status={service.status}
          latency={service.latency}
          trend={service.trend}
        />
      ))}
    </div>
  );
}
```

---

## Related Documentation

- [Authentication Guide](./authentication.md)
- [Error Handling Guide](./errors.md)
- [API Overview](./README.md)
