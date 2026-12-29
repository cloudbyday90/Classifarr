# PostgreSQL Version Compatibility Guide

## Overview

Classifarr uses **embedded PostgreSQL 18** (Alpine package `postgresql18`) for data storage. All data is stored in a single volume at `/app/data/postgres/`.

## CPU Compatibility (AVX / non-AVX)

The pgvector extension can be compiled with AVX optimizations. On older CPUs without AVX support, vector similarity queries can crash PostgreSQL with `Illegal instruction`.

Classifarr ships a **multi-variant pgvector build** by default and prefers the best safe option at startup:

- **AVX2 available** → uses the AVX2-optimized pgvector binary.
- **AVX available** → uses the AVX-optimized pgvector binary.
- **No AVX** → uses the generic (non-AVX) pgvector binary.

The default `multi` build installs the generic binary as the safe image-layer fallback. Runtime staging is controlled by `PGVECTOR_RUNTIME_STAGING`:

- `auto` (default): stage a `vector.so` symlink under `/run/postgresql/pgvector` that points to the immutable image-layer AVX/AVX2 binary and prepend that directory to PostgreSQL's `dynamic_library_path`.
- `disabled`: force the image-layer generic `vector.so`.

The runtime directory can stay mounted `noexec` because the executable shared object remains in the image layer. If symlink staging fails or resolves to an unsafe target, Classifarr logs a warning and uses the image-layer generic `vector.so` instead of failing migrations or restarting.

The shipped Docker Compose example sets `PGVECTOR_RUNTIME_STAGING=auto` and keeps `/var/run/postgresql` mounted as `noexec` by default. This gives supported CPUs the optimized pgvector path without requiring existing Unraid users to receive a compose mount update.

Use this default:

```yaml
environment:
  PGVECTOR_RUNTIME_STAGING: auto
tmpfs:
  - /tmp
  - /var/run/postgresql:rw,noexec,nosuid,nodev,uid=1000,gid=1000,mode=770
```

Keep `nosuid` and `nodev` in place. Do not change this mount to `exec` unless you are deliberately testing the old copy-staging path.

For local source builds in this repo, use the smart compose wrapper so the image is built for the host CPU before the read-only container starts:

```bash
npm run docker:smart:up
```

The wrapper detects host CPU support and sets `PGVECTOR_BUILD` to one of:

- `avx2` when AVX2 is available
- `avx` when AVX is available but AVX2 is not
- `generic` when no AVX support is detected
- `multi` when detection is unavailable and a portable fallback is safer

### Build Options

```
# Default: build both variants (auto-select at runtime)
docker build --build-arg PGVECTOR_BUILD=multi -t classifarr:latest .

# Force non-AVX only (best practice for portability: OPTFLAGS="")
docker build --build-arg PGVECTOR_BUILD=generic --build-arg PGVECTOR_GENERIC_OPTFLAGS="" -t classifarr:generic .

# Force AVX only (conservative AVX flags)
docker build --build-arg PGVECTOR_BUILD=avx --build-arg PGVECTOR_AVX_OPTFLAGS="-mavx" -t classifarr:avx .

# Force AVX2 only
docker build --build-arg PGVECTOR_BUILD=avx2 --build-arg PGVECTOR_AVX2_OPTFLAGS="-mavx2" -t classifarr:avx2 .
```

## Version Compatibility

### Minimum PostgreSQL version

Classifarr requires **PostgreSQL 18 or newer**. There is no upper bound, and newer
major versions are not flagged.

- **Embedded installs** (the default Docker image) always run PostgreSQL 18. An
  existing PostgreSQL 17 data directory is upgraded automatically at container
  start, before Classifarr connects.
- **External PostgreSQL servers** must be upgraded to 18 or newer by their
  administrator. Then restart Classifarr.

Classifarr checks the version of the server it is connected to, not the
deployment type. When the server is older than 18:

- **System > System Information** shows a warning, and Command Center shows one
  alert that links to it.
- Database updates that need PostgreSQL 18 are not applied, and nothing is
  written for them. Updates for older releases still apply as before.
- A release that includes such an update, the first being v0.50.0-beta, does not start
  normal operation until the server is upgraded. It starts in
  [upgrade maintenance mode](migrations.md#upgrade-maintenance-mode) instead: the
  health check reports `maintenance` with HTTP 200, normal features and
  background work stay off, and the container log names the reason. After
  upgrading the server, restart Classifarr.

`GET /api/system/status` reports the result in its `postgres` object; see the
[System API](api/system.md#get-apisystemstatus).

### Data directories

PostgreSQL data directories are **version-specific**. A data directory created with PostgreSQL version X can **only** be opened by PostgreSQL version X.

**Important**: Attempting to open a PostgreSQL 18 data directory with PostgreSQL 17 (or vice versa) will result in startup failure to prevent data corruption.

## Current Version

- **Installed PostgreSQL**: 18 (from Alpine `postgresql18` package)
- **Installed pgvector**: 0.8.7 (source-built for PostgreSQL 17 and 18)
- **Data Directory**: `/app/data/postgres/`
- **Version File**: `/app/data/postgres/PG_VERSION`

## pgvector Extension Updates

Classifarr source-builds the pinned pgvector release for both PostgreSQL 17 and
18. On startup, normal database migrations upgrade an already-installed
`vector` extension to the image's required version with PostgreSQL's
transactional `ALTER EXTENSION vector UPDATE` operation.

The migration does not create `vector` in an existing database that does not
have it. Fresh installations create it through the schema snapshot and apply
the same version normalization before historical migrations are marked as
applied. This keeps new and persisted installations on the same extension
version without changing optional-extension behavior.

Before replacing a production image with a newer pgvector version, take a
regular PostgreSQL backup. The upgrade is forward-only; downgrade requires
restoring a compatible backup or following a separately tested recovery plan.

The 0.8.7 update fixes CVE-2026-103484. Updating this repository does not patch
an already-running container: deploy an image containing the fix, then confirm
`SELECT extversion FROM pg_extension WHERE extname = 'vector';` returns `0.8.7`
(or a newer supported version). Existing mounts and Compose/Unraid settings do
not need changes. External PostgreSQL administrators must install the patched
native extension files before Classifarr applies the database migration.

See the [pgvector security update design](architecture/pgvector-0-8-7-design.md)
and [validation outcome](architecture/pgvector-0-8-7-outcome.md).

## Version Mismatch Error

If you see this error on container startup:

```
==============================================================
ERROR: PostgreSQL version mismatch detected!
Data directory version: 18
Installed PostgreSQL:   18

To prevent data corruption, Classifarr will NOT start.

Options:
1. Use a Classifarr image with PostgreSQL 18
2. Backup and migrate your data to PostgreSQL 17
==============================================================
```

This means your data directory was created with a different PostgreSQL version than what's installed in the container. Current Classifarr images also include an automatic **17 → 18** upgrade path for existing embedded clusters.

## How to Check Your Data Directory Version

```bash
docker exec classifarr cat /app/data/postgres/PG_VERSION
```

## Resolution Options

### Option 1: Use Compatible Classifarr Image

Switch to a Classifarr Docker image that uses the same PostgreSQL version as your data directory.

For example, if your data is PostgreSQL 17:
- Use a Classifarr image that still carries PostgreSQL 17 support, or
- Start the current image and allow the built-in `pg_upgrade` path to migrate the cluster to PostgreSQL 18

### Option 2: Backup and Migrate Data

If you want to migrate data manually into the current Classifarr image (PostgreSQL 18), use the standard dump/restore flow:

#### Step 1: Backup Your Data

```bash
# Using the old container with matching PG version
docker exec classifarr pg_dump -U classifarr classifarr > classifarr_backup.sql
```

#### Step 2: Stop and Remove Old Container

```bash
docker-compose down
```

#### Step 3: Rename or Move Old Data Directory

```bash
# Assuming your data is at /path/to/data
mv /path/to/data/postgres /path/to/data/postgres.old
```

#### Step 4: Start New Container

This will initialize a new PostgreSQL 18 data directory:

```bash
docker-compose up -d
```

#### Step 5: Restore Your Data

```bash
# Wait for PostgreSQL to be ready
docker exec classifarr pg_isready -q

# Restore the backup
cat classifarr_backup.sql | docker exec -i classifarr psql -U classifarr -d classifarr
```

#### Step 6: Verify Data

Check that your data was restored correctly through the Classifarr web interface.

#### Step 7: Clean Up

Once verified, you can remove the old data directory:

```bash
rm -rf /path/to/data/postgres.old
```

### Option 3: Start Fresh

If you don't need to preserve your data:

```bash
# Stop container
docker-compose down

# Remove data directory
rm -rf /path/to/data/postgres

# Start container (will initialize fresh database)
docker-compose up -d
```

## Preventing Version Mismatches

### Pin Your Docker Image Tag

Instead of using `latest`, pin to a specific version:

```yaml
# docker-compose.yml
services:
  classifarr:
    image: cloudbyday90/classifarr:v0.38.0  # Pin to specific version
```

### Use Named Volumes

Docker named volumes make it easier to manage data:

```yaml
services:
  classifarr:
    volumes:
      - classifarr-data:/app/data

volumes:
  classifarr-data:
```

### Regular Backups

Schedule regular backups of your PostgreSQL database:

```bash
# Add to cron
0 2 * * * docker exec classifarr pg_dump -U classifarr classifarr | gzip > /backups/classifarr_$(date +\%Y\%m\%d).sql.gz
```

## Troubleshooting

### Check PostgreSQL Version in Container

```bash
docker exec classifarr psql --version
```

### View PostgreSQL Logs

```bash
docker exec classifarr cat /app/data/postgres.log
```

### Inspect the Most Recent Startup Failure

```bash
docker exec classifarr sh -lc 'tail -n 200 /app/data/postgres.log'
```

Look for the first `FATAL:` or `PANIC:` line. That line is usually the real root cause, while `pg_ctl: could not start server` is only the wrapper error.

If the first failure line looks like this:

```text
FATAL: could not access file "pg_stat_statements": No such file or directory
```

the real issue is not cluster initialization. PostgreSQL finished `initdb`, then refused to start because `shared_preload_libraries` referenced `pg_stat_statements` while the runtime library was missing from the image. Classifarr now treats `pg_stat_statements` as optional observability:

- Fresh installs continue to boot even if the extension runtime is temporarily unavailable.
- Existing data directories have stale `pg_stat_statements` preload lines stripped automatically so PostgreSQL can start.
- If a later image restore makes the extension available again, startup preflight will install it automatically.

You can confirm the current status from inside the container:

```bash
docker exec classifarr psql -U classifarr -d classifarr -c "SHOW shared_preload_libraries"
docker exec classifarr psql -U classifarr -d classifarr -c "SELECT name, installed_version FROM pg_available_extensions WHERE name = 'pg_stat_statements'"
docker exec classifarr psql -U classifarr -d classifarr -c "SELECT extname FROM pg_extension WHERE extname = 'pg_stat_statements'"
```

### Included Config Files During PG17 -> 18 Upgrade

PostgreSQL supports `include`, `include_if_exists`, and `include_dir` inside `postgresql.conf`. Those files remain part of the supported configuration surface for Classifarr because they can live under the persisted cluster directory in `/app/data/postgres/`.

Classifarr's upgrade/startup boundary is intentionally narrow:

- Classifarr **does** auto-normalize its managed settings in `postgresql.conf` and `postgresql.auto.conf`.
- Classifarr **does not** rewrite arbitrary included config trees during PG17 -> 18 upgrade.
- If startup diagnostics report included config files, review those files manually for old path-format assumptions such as malformed `dynamic_library_path` or stale `shared_preload_libraries` entries.

That policy is deliberate. PostgreSQL's own `pg_upgrade` guidance treats included config files as part of the administrator-managed configuration set that may need review and adjustment in the new cluster, rather than something tooling should rewrite blindly.

### Unraid Storage Guidance

If you run Classifarr on Unraid:

- Keep the `appdata` share on a cache or named pool for Docker workloads when possible.
- Stop Docker before moving `/mnt/user/appdata/classifarr` between pools, disks, or share layouts.
- After any move, confirm the files are still owned by the container UID/GID you run with, typically `99:100`.

### Slow Startup or Recovery

The embedded database gets one startup attempt with a default **300-second**
readiness window. The application, scheduler and backfills do not start before
PostgreSQL is ready. Existing Compose and Unraid templates need no new setting.

`EmbeddedDatabaseStartup` messages show the current wait phase, elapsed seconds
and remaining budget. These are not a recovery percentage or proof that disk
I/O is progressing. PostgreSQL's detailed recovery messages remain in
`/app/data/postgres.log`.

If startup fails:

1. Read the startup error and PostgreSQL log; check free space and storage health.
2. Stop competing instances sharing the same database directory. Do not remove
   `postmaster.pid`, reset WAL, or disable `fsync` to force startup.
3. If PostgreSQL is making genuine recovery progress but needs more time, set
   `CLASSIFARR_POSTGRES_STARTUP_TIMEOUT_SECONDS` to a whole number from 1 to 1800
   and recreate the container through your normal deployment tool. An existing
   `PGCTLTIMEOUT` setting is used when the Classifarr-specific setting is absent.
   Pass the override into the container's environment; editing a Compose `.env`
   file alone does not inject a variable absent from its `environment` mapping.

The deadline does not restart when progress is logged. On timeout or cancellation,
the helper requests fast shutdown of only its own launched database process and
waits up to 20 seconds. An unconfirmed stop remains a failure, never readiness.
The host can still force-stop the container earlier than this; saved health,
auto-healer and shutdown settings are not changed by an image update.

This window covers PostgreSQL startup, not `initdb`, major-version upgrades,
checksum conversion or schema migration. See the
[startup design and tradeoffs](architecture/embedded-database-startup-design.md)
and [validation outcome](architecture/embedded-database-startup-outcome.md).

### Runtime Database Monitoring

Classifarr looks at the embedded database every five seconds: is its process still
running, and does its lock file `postmaster.pid` still belong to it? It stops only
when the answer is no. The process is asked for without using the data folder, and a
missing or different lock file counts when a second look confirms it.

**While Classifarr runs, storage that does not answer does not stop it.** The check waits
for as long as the database process runs, and everything continues when the storage
answers. Requests that need the database are slow or fail during that time. The health
endpoint is unchanged. A start still has time limits, see below.

You see this on the Logs page, under `DatabaseSupervision`:

- **Classifarr could not check its database for a while and kept running** — the
  storage was silent for more than three seconds. The entry shows since when, and closes
  itself with the duration when the check works again. If this happens three times in a
  day, the newest entry stays open until it has been quiet for a day. There is at most
  one new entry an hour. If it returns often, check the storage that holds the data folder.
- **Classifarr stopped because …** — written at the next start when the database or the
  main process of Classifarr had ended unexpectedly, or when the storage did not answer
  during a start. It shows the reason, the time and what to look at. If the storage was
  still silent then, the reason could not be saved and is only in the container log.

The container log has the exact times. `EmbeddedSupervisor` writes a change once:

| Status or stop reason | Meaning | Next step |
| --- | --- | --- |
| `database_probe_waiting` | A check has no answer yet | None. Investigate the storage if it happens often |
| `database_probe_still_waiting` | Still no answer, repeated every five minutes | Check the storage and the host |
| `database_probe_recovered` | The database was confirmed again | None |
| `database_process_ended` | The PostgreSQL process is gone | Read the PostgreSQL log. Look for a lack of memory or a full disk |
| `database_lock_missing` | `postmaster.pid` is gone | Check whether something moved or cleaned the data folder. Do not create the file yourself |
| `database_lock_changed` | `postmaster.pid` names another process | Make sure that no second container uses this data folder |
| `database_probe_exit_unconfirmed` | During a stop, a check still had no answer after ten seconds | None for the data: PostgreSQL recovers at the next start. Check the storage |

Whether the container starts again after it stopped by itself is up to its restart
policy. The Compose files use `unless-stopped`. For Unraid, see
[Start again after an error](../unraid/README.md#start-again-after-an-error).

See the [design](architecture/embedded-database-storage-stall-design.md).

### Bounded adoption and shutdown

After PostgreSQL has started, Classifarr verifies its process for up to 60 seconds
before it starts the application. A shutdown takes at most twenty-five seconds,
including the reads of the lock file. A cancelled operation gets one additional
second to finish. These are internal limits, not Compose, Unraid or Synology
settings. Your host's stop timeout still wins.

Adoption here means verifying the embedded PostgreSQL process. It does **not**
adopt an unknown library-ingestion writer or recover a legacy import.

| Log status or reason | Meaning | Next step |
| --- | --- | --- |
| `database_operation_timeout` | The operation exceeded its fixed budget; cancellation joined | Check storage latency and PostgreSQL logs before restarting |
| `database_operation_cancelled` | Host shutdown cancelled pending adoption, or a caller cancelled an operation | Do not assume the database was adopted or stopped |
| `database_operation_unjoined` | Cancellation could not confirm completion within one second | Inspect host/kernel I/O; no further database command is issued |
| `database_shutdown_unconfirmed` | Clean stop could not be verified | Check PostgreSQL logs and container status; do not delete `postmaster.pid` or reset WAL |

The supervisor drains application and maintenance work before an identity-checked
fast stop. It reports `database_stopped` only after clean control-data confirmation
and an absent PID file. Cancelling `pg_ctl` does not cancel a shutdown request
already sent to PostgreSQL; the controller never retries it after failure.

Run `npm run docker:smoke:postgres-lifecycle` with `IMAGE_NAME` set to the candidate
image for the isolated Linux rehearsal. It uses temporary data and simulated
slow reads, not host appdata or a physical-storage benchmark. See the
[design and tradeoffs](architecture/embedded-database-lifecycle-io-design.md) and
[validation outcome](architecture/embedded-database-lifecycle-io-outcome.md).

## Support

If you encounter issues during migration:
1. Check existing GitHub issues: https://github.com/cloudbyday90/Classifarr/issues
2. Create a new issue with:
   - Your PostgreSQL versions (old and new)
   - Error messages
   - Steps you've tried

## Loaded container shutdown check

Run the focused rehearsal against a locally built candidate image:

```sh
IMAGE_NAME=classifarr:test npm run test:local:embedded-shutdown-drill
```

It creates isolated synthetic containers and volumes, tests real HTTP and
scheduled maintenance work at 10- and 60-second host stop deadlines, checks
database state offline, and restarts to verify data recovery. It removes only
its generated resources. It does not rebuild or restart your installation.

Exit 137 in the frozen-app/10-second scenario is the expected host kill, not a
clean shutdown. The same fault with 60 seconds allows the supervisor to stop
PostgreSQL cleanly, but still exits 1 because the app had to be killed. See the
[design](architecture/embedded-loaded-shutdown-design.md) and
[results](architecture/embedded-loaded-shutdown-outcome.md).

## Queue recovery check

For interrupted queue work, run the separate claim-recovery rehearsal:

```sh
IMAGE_NAME=classifarr:test npm run test:local:queue-recovery-drill
```

It uses the same isolation and cleanup safeguards, with synthetic metadata and
classification tasks. It checks graceful release, forced-kill expiry recovery,
new claim tokens and stale-write rejection. Classification may wait for the
normal 60-second recovery sweep. No AI provider or media server is contacted.
This does not prove exactly-once external actions. See the
[queue recovery design](architecture/queue-shutdown-recovery-design.md) and
[results](architecture/queue-shutdown-recovery-outcome.md).

## Additional Resources

- [PostgreSQL Upgrade Documentation](https://www.postgresql.org/docs/current/upgrading.html)
- [pg_dump Documentation](https://www.postgresql.org/docs/current/app-pgdump.html)
- [pg_restore Documentation](https://www.postgresql.org/docs/current/app-pgrestore.html)
