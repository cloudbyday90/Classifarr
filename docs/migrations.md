# Database migrations

Classifarr applies pending migrations during normal startup. Separately managed
database deployments can use the explicit maintenance command below. The bundled
Docker image requires startup maintenance; unchanged valid saved Compose/Unraid
configurations use that default without adding a new environment variable.

## Implementation

| Component | Location |
| --- | --- |
| Migration runner | `server/src/config/migrations.mjs` |
| Guarded maintenance | `server/src/services/databaseSchemaMaintenance.mjs` |
| Migration files | `database/migrations/` |
| Fresh schema snapshot | `database/schema/current.sql` |
| Applied history | `schema_migrations` |

Each migration and its ledger entry commit in one transaction. Files use the
repository's numeric/timestamp ordering. Fresh databases start from the schema
snapshot, then apply pending migrations. Do not add service-level runtime DDL as
a substitute for a reviewed migration.

Every path that runs migrations, including a bare `node src/index.mjs` start,
refuses a database whose ledger lists a file this build does not package
(`schema_version_not_supported`). The log explains that a newer build or another
branch applied it. Developers who switch branches against one database should
give each branch its own database rather than delete ledger rows.

Files sorting after `UUID_PROGRAM_FIRST_MIGRATION`
(`server/src/config/migrationClass.mjs`) follow the
[migration runner rules](architecture/uuidv7-migration-runner-rules-design.md):
a class header on line 2, a per-file time bound (`lock_timeout` 5 s,
`statement_timeout` and `transaction_timeout` 90 s), and lint checks in
`npm run migration:check`. Each committed file reports its duration.

Those files need PostgreSQL 18 or newer. Before the first of them, the runner
reads the connected server's version once. Below 18 it applies nothing from that
file on, writes nothing for the check, and refuses with
`postgres_version_unsupported`; older pending files still apply. On a fresh
database it refuses before the schema snapshot, because the snapshot includes
those files. Schema readiness refuses the same way whenever such a file is
packaged. See the
[PostgreSQL admission design](architecture/uuidv7-postgres-admission-design.md).

## Creating a migration

Use the repository generator and review its output:

```sh
npm run migration:create -- my_change
```

Keep each migration focused. Never edit an already-applied file. Explicitly define
replay safety: `IF NOT EXISTS` alone does not verify an existing object's definition,
and not every migration is safe to run twice. Test upgrades and fresh installs on
isolated databases. Update the authoritative schema snapshot using the repository
schema tools and document behavior changes under Unreleased.

## Diagnose a failed update

Startup logs name the file with `Failed to apply <filename>` and its error. A
missing ledger record alone cannot distinguish never-run from failed work.
If startup fails before HTTP is available, inspect container logs; the dashboard
cannot load. Preserve a backup and fix the reported cause before retrying.

Read-only history inspection:

```sql
SELECT filename, applied_at FROM schema_migrations ORDER BY applied_at;
```

Do not insert success records, delete migration history, or blindly rerun an
applied non-idempotent migration to clear a warning. An applied record with
missing/changed objects needs a reviewed repair, not a fabricated ledger entry.

## Separately managed migrations

Only the installation's database administrator should run this operation using
that installation's maintenance credentials, after backing up and stopping **all**
application runtimes connected to that database. From `server/` (or `/app` in the
image's maintenance environment):

```sh
node src/scripts/runDatabaseSchemaMaintenance.mjs --apply
```

The command acquires the maintenance lock, checks restore readiness, and applies
pending files. A busy result is exit 75. A held result is exit 77: an update
cannot be applied yet, and nothing from that update on was applied. The printed
result names the reason. A restore-verification refusal is exit 78 and is not
permission to bypass the restore guard. Keep workers stopped on failure and
inspect maintenance logs. Do not grant the web process elevated credentials.

## Upgrade maintenance mode

Some updates can only be applied once a condition is met, for example a
PostgreSQL server of version 18 or newer. When such an update is held, Classifarr
applies every update before it, applies nothing from it on, and starts in
upgrade maintenance mode instead of normal operation:

- The web server stays reachable. `/health` returns HTTP 200 with
  `status: maintenance`, so the container health check passes and the container
  is not restarted.
- Normal features, background work, Discord and webhooks stay off. Only sign-in
  is available, and only when the database already has an administrator.
- Every page opens the upgrade maintenance page. It explains why the update is
  waiting, one line per reason. After an administrator signs in, it also shows
  the server's PostgreSQL version where that is the reason, the steps this
  update may need (prepare existing records, back up the database, verify the
  backup, apply the update) with their saved status, the last problem, and
  what happens when the hold clears. Cancel and Retry are shown, and stay
  unavailable with an explanation until a step that they control exists. The
  page refreshes every 10 seconds. If the database has no administrator yet,
  the page says that sign-in is unavailable until the update is applied.
- The container log names the reason with fixed guidance. A held update is not
  a migration failure and does not ask you to open an issue.

Classifarr checks every 30 seconds whether the update is still held, so a hold
that clears while it runs, such as an external PostgreSQL server upgraded
underneath it, needs no restart. Each check is read-only.

Upgrade maintenance mode cannot be selected with `CLASSIFARR_RUNTIME_MODE`, and
restore mode takes precedence over it. When the reason clears, the application
exits with code 79. In the Docker image, maintenance then runs once more and
normal operation starts; any further exit is left to the container's restart
policy. Outside the image, start Classifarr again. With separately managed
migrations, run the maintenance operation above first, as for any release.

Other migration failures are unchanged: the container exits and no web server
starts.

For the bundled database, `CLASSIFARR_SCHEMA_MAINTENANCE` must be omitted (the
default) or `startup`. The staged `external` mode is for separately maintained
non-embedded runtimes, not a general workaround for Docker startup failures.

## Library import diagnostics

Command Center identifies the exact compatibility migration, its recorded state,
the connection protocol and named missing/changed/disabled import triggers. Reads
do not run repairs. For disabled, otherwise matching safeguards, open the library
and choose **Check repair options**. A confirmed repair creates and verifies a
private database archive, briefly excludes import writes with database locks,
enables only verified safeguards and records an atomic audit. No broader web
credentials or Compose/template edits are introduced. Missing or changed
definitions still require a reviewed software repair.

See the [repair procedure and limits](architecture/ingestion-safeguard-repair-outcome.md)
for backup retention, specific refusals and the authorized maintenance CLI.

These checks do not reconstruct a historical migration failure or diagnose
arbitrary host mounts. See the
[guidance design](architecture/command-center-recovery-guidance-design.md).
