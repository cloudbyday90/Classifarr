# v0.50.0-beta release design

On 2026-12-23 the maintainer asked for the version bump and release notes and made the
three choices below. Committing, pushing main, creating and pushing the tag, registry
cleanup and deployment each need separate approval.

## Candidate and scope

The [previous release](release-0.49.7-beta-outcome.md) passed the published verifier on
December 20. The [changelog review](release-0.50.0-beta-changelog-review.md) covers 33
commits through `cb89ea1439de7b7bed8b31b480107064f0f71472`, whose eight workflows all
passed. Local and remote main matched and no pull request was open. Tags and published
releases ended at v0.49.7-beta. Recheck availability before tagging.

- **PostgreSQL 18 is required.** `20261222_120000` is the first migration held on an older
  server. The default image already runs 18. An external server that is older leads to
  upgrade maintenance mode, not a stopped container.
- **Upgrade safety for later releases.** Upgrade maintenance mode, the verified backup, the
  checked apply step, the in-app restore, the readiness card and background preparation. No
  packaged file is gated and no table is enrolled, so the backup, apply and restore steps
  do not run in this release. Say so in the notes.
- **UUIDv7 groundwork.** Nothing is converted. See the
  [outcome and pilot entry list](uuidv7-phase-0-outcome.md).
- The automatic comparison pause fix, tooling updates and two dependency advisories.

This release ships on its own. The first release that converts tables waits for seven clean
days of it on the production instance (entry rows 8 and 9 of that list).

## Operator impact

- Two additive startup migrations: `20261222_120000` (a function) and `20261222_120100` (the
  `schema_upgrade_work` table). No existing row changes.
- An image from v0.49.7-beta or earlier refuses the updated database because its ledger
  lists files that image does not have. Going back needs the backup taken before the upgrade.
- The first automatic comparison run evaluates its current sample again, and an active
  quality study ends.
- `SCHEMA_UPGRADE_BACKUP_DIR` is new and optional.

## Maintainer choices

- **Version.** v0.50.0-beta rather than v0.49.8-beta, to signal the PostgreSQL 18
  requirement.
- **GitHub Latest.** Publish this exact tag as a full release with the Latest badge and keep
  the beta identifier.
- **Automatic Docker Hub retention.** Skip it for this tag. On December 24 (UTC) the
  [live list](https://hub.docker.com/v2/repositories/cloudbyday90/classifarr/tags?page_size=100)
  held `latest` and v0.49.0-beta through v0.49.7-beta. With the new tag, keeping five would
  delete **v0.49.0-beta, v0.49.1-beta, v0.49.2-beta and v0.49.3-beta**.
- Both exceptions are moved to this exact tag in `ci.yml`, the publication validator and its
  test, and the installation workflow validator.

[Docker Hub](https://hub.docker.com/v2/repositories/cloudbyday90/classifarr/) reported 23,467
image pulls at `2026-12-24T00:09:22Z`, excluding GHCR.

## Verification plan

Follow the [release runbook](../../.agent/workflows/release.md).

1. Version contract, documentation checks, lint, `test:ci`, Knip, the three audits and the
   publication workflow tests, with the pinned Node 24.22.3 and npm 12.2.2. CI on the exact
   commit decides.
2. Schema snapshot in a disposable image with `DUMP_CONTAINER` cleared, repeated until its
   SHA-256 stays the same, and `docker:smoke:pgss`.
3. After the signed commits: installation acceptance and the frozen no-cache rehearsal on
   the clean source, the production policy browser check and the provider fault test.
4. The isolation and restore recovery drills, which CI does not run, passed on `cb89ea143`.
   The release changes only version text, documents and release tooling after it. Run them
   again if startup code changes.
5. The [security checklist](../SECURITY_CHECKLIST.md) and the repository's publication
   settings.
6. After approval: push main and require its workflows, then tag, watch the tag run and run
   the published verifier. Record all of it in the outcome document.
