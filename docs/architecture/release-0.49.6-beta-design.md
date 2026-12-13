# v0.49.6-beta release design

The maintainer chose this version on 2026-12-13, accepted the local soak of
revision `24d43423d` (whose later commits change a test fixture and the
changelog only) and approved release preparation and a local version commit. Pushing `main`, tagging and publishing each need separate approval.
Use the [release runbook](../../.agent/workflows/release.md).

## Candidate and scope

- Base the release on clean `main` after the consolidated changelog commit.
  Compare with the published v0.49.5-beta. The original development record is
  preserved verbatim. See the [changelog review](release-0.49.6-beta-changelog-review.md).
- After the version commit, the maintainer added one fix: native-intent change
  receipt cleanup selects by the earlier of its own cutoff and the database
  clock's, so a fast application clock cannot roll back the cleanup. It came
  from a review of test clock handling, which found no other defect needing a
  change. The retention window and the database guard are unchanged.
- No file under `database/` changed since v0.49.5-beta. The release adds no
  migration, so the checked-in schema snapshot stays as it is.
- The UUIDv7 identifier program stays on its own branch and is not part of
  this release.
- Docker Hub reported 22,779 image pulls for `cloudbyday90/classifarr` at
  07:08:02 Eastern on 2026-12-13. This count excludes GHCR.
  [Repository statistics](https://hub.docker.com/v2/repositories/cloudbyday90/classifarr/)

## Publication choices

- GitHub Latest: the maintainer chose full-release status for this exact tag,
  as for v0.49.5-beta. The package, UI, tag and notes keep the beta label.
  The workflow and its validator scope the designation to `v0.49.6-beta`.
- Docker Hub retention: the maintainer chose to skip the automatic
  keep-newest-five job for this tag. Docker Hub holds six version tags
  (v0.49.0-beta through v0.49.5-beta) plus `latest`; the job would otherwise
  delete v0.49.0-beta and v0.49.1-beta. No registry tag or GitHub release page
  is deleted as part of this release.

## Verification

- Run fresh `lint`, `test:ci` and all three audits on the exact version commit.
  Both coverage reports must be fresh. Rerun suspected load flakes alone and
  record them.
- Run the local installation and eight-phase routing acceptance, and the
  frozen no-cache rehearsal (soak plus standard, Unraid and custom profiles) on
  the same clean commit. Never attach live appdata or the maintainer's running
  container. Require owned-resource cleanup.
- Complete the [security checklist](../SECURITY_CHECKLIST.md) and record its
  limits.
- Local Node 24.18.1 and npm 12.0.2 differ from the pinned 24.22.3 and 12.2.2.
  Local results are preliminary; the exact-source CI on the pushed commit is
  authoritative. Record the gap in the outcome.
- After the push, require every main workflow for the exact SHA, then verify
  immutable releases and both protected environments before tagging. Tag CI
  signs the index and v4 evidence, runs both native routing consumers and arm64
  scheduled recovery, publishes the immutable release and promotes the
  original digest in both registries.
