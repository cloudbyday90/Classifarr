# v0.49.7-beta release design

On 2026-12-20 the maintainer approved v0.49.7-beta, a signed local version
commit and the two publication choices below. Pushing main, creating and
pushing the tag, cleanup and deployment each require separate approval.

## Candidate and scope

The [previous release](release-0.49.6-beta-outcome.md) passed the published
verifier on December 20. The [changelog review](release-0.49.7-beta-changelog-review.md)
covers 13 commits through `23c54209da1e9319f09c1626e965ba4220d8ab6e`.
Local and remote main matched. GitHub returned no open pull requests,
including Dependabot. The fetched tags and published releases ended at
v0.49.6-beta. Recheck availability before tagging.

- Lead with History status, automatic re-runs of unanswered decisions and
  the daily check for completed retries. Distinguish a saved result, no
  record and missing evidence. Include the queue refill fix, diagnostic
  changes, dependency advisories and test tooling.
- Tell API consumers to move to the Command Center or the
  [pending answers contract](../api/classification.md#pending-classification-answers).
  `GET /api/prompts/pending`, `GET /api/prompts/batch` and
  `POST /api/prompts/:id/respond` return 410 after authorization. The POST
  retains the administrator check. Recorded prompt detail remains readable.
- Call out `POSTGRES_SLOW_QUERY_THRESHOLD_MS=0`. It disables warnings where
  earlier versions logged every query. Use a positive integer for a threshold.
- Plan for a consistent backup of appdata, database and encryption keys and
  stop older writers before upgrade. The four December 19 migrations add
  task links, repair waiting History rows in place, remove `pending` from
  allowed History states and record the last two maintenance results.
  The repair takes an exclusive History lock and rebuilds an index. Keep the
  pre-upgrade backup and exact image together. Downgrade compatibility is unproven.

## Timing and operator impact

Aim to publish by 2027-01-05 and, with separate deployment approval, deploy
by January 8. Evidence for six retried production History rows is expected
to expire around January 12. Allow time for daily maintenance and a repeat
pass if rows are busy. Check the saved result in the Command Center.
After expiry the check may have to report a result as unlinked.
This deadline comes from the handoff. Production was not queried for this review.
Leave the ongoing WAL timing measurement alone.

## Approved publication choices

- **GitHub Latest.** Publish this exact tag as a full release with the
  Latest badge. Keep the beta identifier in the tag, packages, UI and notes.
  Registry `latest` promotion is independent.
- **Automatic Docker Hub retention.** Skip the job for this tag.
  The [live tag list](https://hub.docker.com/v2/repositories/cloudbyday90/classifarr/tags?page_size=100)
  on December 20 contained `latest` and v0.49.0-beta through v0.49.6-beta.
  Ordered by `last_updated`, adding the new tag and keeping five would delete
  **v0.49.0-beta, v0.49.1-beta and v0.49.2-beta**. Skipping the job preserves
  them. Recheck the list before publication and revisit any changed deletion set.
- Scope both exceptions to the exact new tag in
  one reviewed main commit covering `ci.yml`, the publication validator and
  its test, and the installation workflow validator. Exercise the rejection
  tests and require CI on that commit. No manual registry or release-page
  cleanup is included.
- [Docker Hub](https://hub.docker.com/v2/repositories/cloudbyday90/classifarr/)
  reported 23,199 image pulls at `2026-12-20T17:59:51.6758672Z`, excluding
  GHCR.

## Verification plan

Follow the [release runbook](../../.agent/workflows/release.md). The
[runbook commit's CI](https://github.com/cloudbyday90/Classifarr/actions/runs/50644674874)
passed on attempt 1, as did OSV, CodeQL, Gitleaks, Trivy and resource capacity.
Its main workflow ran build and test, database, installation and acceptance
jobs. Tag-only jobs, synthetic replay and manual cleanup were skipped.
The release commit needs fresh results.

1. Align version fields, lockfile roots, UI, README, dated
   changelog and public notes. Review lockfile changes, validate the tag
   and inspect assembled notes. Use SSH signing through 1Password and
   file-based commit messages for each local commit.
2. Use the local pinned Node 24.22.3 and npm 12.2.2 tools for qualification.
   The host defaults are Node 24.18.1 and npm 12.0.2. Record any results
   from those as preliminary. Install all three lockfiles, rerun lint, `test:ci`,
   server Knip, all three audits and actual npm parser resolution locally,
   in the builder and in CI. Check the runtime image for package-manager
   paths. Record the Windows DNS embedded-NUL case without a waiver.
   Require fresh server and client coverage and the ratchet.
3. Inventory local artifacts and preserve other projects, rollback assets,
   the running service, its data and shared cache. Clear `DUMP_CONTAINER`,
   set `IMAGE_NAME` to a unique disposable image, run only
   `db:dump-schema:container` and repeat `db:check-schema:container` until
   the before and after SHA-256 match. Review the SQL and ownership digest,
   run `inventory:ownership:check` and `docker:smoke:pgss` on the verified
   inputs, then remove the owned image. Commit any changes and repeat
   affected checks before freezing.
4. Complete the [security checklist](../SECURITY_CHECKLIST.md), production
   policy browser check and isolated provider-fault test. On clean signed
   source, run local installation acceptance and the frozen no-cache
   rehearsal. Verify exact images, 12 installation checks, eight routing
   steps, no provider writes, soak budgets, all three profiles and cleanup.
5. Ask before pushing main. Watch that SHA and check immutable releases,
   protected tag environments, reviewer availability and credential scope.
   Obtain separate approval for tag creation and push. Watch the exact
   attempt, verify signed v4 evidence, native routing, arm64 recovery and
   both registry graphs with the published verifier. Record commands,
   identities, results, skips and gaps in the outcome before announcement.
