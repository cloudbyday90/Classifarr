# v0.50.0-beta changelog review

Reviewed on 2026-12-23. The range starts at published v0.49.7-beta,
`87f428d2530446b9d21a6834b58816114a673bcd`, and ends at
`cb89ea1439de7b7bed8b31b480107064f0f71472` on main: 33 commits, one of them a merge, and 340
changed files.

## Archive fidelity

- The [development archive](../changelog/CHANGELOG-2026-12-pre-release-0.50.0.md) keeps the
  original Unreleased heading and every entry. The block with one final LF has SHA-256
  `acdb8b15f980bb61980574b0017f31fabf88ffcb8c32c9f0ecbff38aff4b8584`.
- The v0.49.5-beta entry moved unchanged to its
  [own archive](../changelog/CHANGELOG-2026-11-release-0.49.5.md) to keep the root file under
  300 lines. SHA-256 `f15f5c1fc9bd4e1983a5454de6396e437f078a87a1c88b39f1da50eb445ba1a7`. Its
  relative links are read from the repository root, as in the v0.49.4-beta archive.
- The v0.49.7-beta and v0.49.6-beta entries stay in the [root changelog](../../CHANGELOG.md)
  unchanged, SHA-256 `8001dd34172b9eed4a16db4e1f89b7a54596960659422ac1c4bfd3e1966b718f`.

## Comparison with the changed files

| Area | Outcome retained in the summary |
| --- | --- |
| Startup, bootstrap and entry points | Upgrade maintenance mode, its page and health answer, automatic recheck, refusal of a database updated by a newer build |
| PostgreSQL version check | The requirement, automatic upgrade of the bundled data folder, action for external servers, where an older server is reported |
| Backup, apply and restore services | When each runs, what an administrator can do, limits (unencrypted, two kept, disk space, database account, external maintenance), rollback on failure |
| Readiness and preparation | Checks and their interval, the alert, the rehearsal, pause and resume. States that no table uses preparation yet |
| Routes and API | Administrator sessions only, no API keys, CSRF, rate limits, revision check |
| Migrations and schema | Two additive startup migrations, no changed rows, downgrade needs a backup |
| Record IDs | Inventory, codecs, constructor, guarded rebuilds, rehearsal tool. States that IDs and their API use are unchanged |
| Automatic comparison | Shorter pauses, the repeated sample, the ended quality study |
| Selected deployment | Starts upgrade maintenance and keeps backups. Restore is not available there |
| Configuration | `SCHEMA_UPGRADE_BACKUP_DIR` added, unused `DATABASE_URL` example removed |
| Deployment files | No Compose or Unraid template change. The Dockerfile only stops copying the retired compiler patch |
| Tooling and CI | TypeScript, ESLint, Knip, testcontainers, vue-tsc, OSV action, release map, migration checks, upgrade validation timing |
| Security | axios and postcss-selector-parser with both advisory IDs and actual exposure |

The release notes give the same facts in plain words and lead with the PostgreSQL 18
requirement. They say that no update in this release uses the backup or restore. The pause
figures come from one local test with about 7,600 cached vectors: the longest pause was
2,609 ms before the change and 429 ms after it.
