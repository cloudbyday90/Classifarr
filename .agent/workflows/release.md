---
description: Prepare, verify, and explicitly authorize a Classifarr release
---

# Classifarr release runbook

Reviewed 2026-12-20. Commands run from the repository root unless noted.
The checked-in workflow and validators are authoritative; this document does not
authorize publication, live deployment, or a version bump.

## 1. Establish the candidate

Stay on `main` unless the maintainer requests otherwise. Inspect the worktree,
remote tags and published releases before choosing an unused version:

```bash
git status --short --branch
git fetch origin main --tags
gh release list --repo cloudbyday90/Classifarr --limit 10
git tag --sort=-v:refname
```

Use the saved GitHub CLI login. Do not print or copy tokens into commands, logs,
Markdown, or artifacts. A local tag list alone cannot establish release state.
Do not reuse a published version or silently carry unrelated changes. In
PowerShell a stale `GITHUB_TOKEN` can override the keyring login; clear it for
each command: `$env:GITHUB_TOKEN = $null; gh ...`.

### Close out the previous release and open pull requests

Before freezing a new candidate, confirm the previous release has its outcome
document and a published-release verifier result (section 5). If either is
missing, finish it or record the gap in the new release's evidence.

Review open pull requests, including Dependabot. Implement accepted changes as
signed commits on `main`; do not merge pull-request branches. Close or comment
on each pull request so the record shows its result.

### Keep the release documents together

Each release keeps three documents in `docs/architecture/`, following the
v0.49.6-beta set:

- `release-X.Y.Z-beta-design.md`: version, scope, maintainer choices (including
  the publication choices in section 3) and the verification plan.
- `release-X.Y.Z-beta-changelog-review.md`: archive fidelity and per-system
  coverage from the changelog consolidation below.
- `release-X.Y.Z-beta-outcome.md`: exact SHAs, image IDs, commands, results,
  checklist outcomes and remaining gaps.

### Know which results are preliminary

Local Node and npm may differ from the pins in `.nvmrc` and
`package.json#packageManager`. Record the versions used. Local results are then
preliminary, and the exact-SHA CI run on the pushed commit is authoritative.
Record the gap in the outcome document.

Use Node from `.nvmrc` and npm from `package.json#packageManager`. Install from
the three committed lockfiles with `npm ci`, `npm --prefix server ci`, and
`npm --prefix client ci`. Do not run an unpinned NPX tool to prepare a release.

### Consolidate the changelog before freezing the candidate

This review is required for every release. Follow the
[changelog conventions](../../docs/CHANGELOG-CONVENTIONS.md):

1. Review Unreleased against the changes since the previous published release.
   Account for every changed system/component, including deployment, migrations,
   dependencies, tooling and security; do not reduce the record to feature highlights.
2. Lead with a short TL;DR, then group entries by system and current outcome.
   Consolidate related entries and duplicate sections; use each standard category
   at most once, in the documented order. Replace per-commit/PR chronology with
   the combined result, not a list of implementation steps.
3. Preserve required operator actions, compatibility changes, data-preservation
   behavior, security boundaries and known limits. Distinguish enabled behavior
   from experiments or gated work; local validation is not release approval.
4. Keep the root changelog near 300 lines or fewer. If Unreleased is too long,
   preserve its original entries verbatim in a dated pre-release archive before
   shortening it. Record the consolidation date, link the archive from both the
   root archive list and Unreleased, and keep earlier archives reachable. Never
   overwrite an existing archive; use a descriptive suffix when necessary.
5. Compare the archive with the pre-edit record and confirm no development entries
   were lost or rewritten. Leave published entries unchanged; if older releases
   need archiving, move their complete blocks unchanged and retain working links.
6. Check local links, heading uniqueness/order and system coverage manually.
   Run the documentation checks below and review the diff. Do not mark this review
   complete just because Markdown lint passes; it cannot establish coverage or
   historical fidelity.

```bash
npm run lint:docs
npm run policy:product-language-audit
git diff --check
```

Release notes, the changelog, runtime files, client copy and operator docs must
not use internal work labels such as "Phase 2", "P0-3" or "round 3".
`docs/architecture` is exempt. The product-language audit catches most of them;
reread the release notes as well.

Finish and commit this documentation review before the frozen candidate rehearsal.
Record its outcome and any omissions with the release evidence. Consolidation
alone does not authorize a version bump, tag, release or deployment.

### Align version metadata only after approval

Ordinary development keeps changes under **Unreleased**. Only after explicit
release approval, choose a new SemVer tag such as `vX.Y.Z-beta` and align:

- Root, client, and server `package.json` versions.
- Each corresponding lockfile's root version and `packages[""].version`.
- `client/src/constants/appVersion.js`, README badge and source-version marker.
- The first `RELEASE_NOTES.md` entry and dated `CHANGELOG.md` entry; retain a
  fresh Unreleased section. Follow the [changelog conventions](../../docs/CHANGELOG-CONVENTIONS.md).

Prefer standard SemVer. Historical letter-qualified tags have a compatibility
mapping in `scripts/lib/releaseCandidateVersion.mjs`; do not invent another.
Refresh lockfile metadata with `npm install --package-lock-only --ignore-scripts`
in each package and review the diff for unintended dependency changes.

### Refresh the release's download milestone

For every release, check the live Docker Hub repository statistics at
<https://hub.docker.com/v2/repositories/cloudbyday90/classifarr/>. Confirm the
response identifies `cloudbyday90/classifarr` and has a non-negative integer
`pull_count`; do not use a cached search snippet or the previous release's count.

- Include the verified count, observation date and source link in both the
  README and the new `RELEASE_NOTES.md` entry before freezing the candidate.
- Label it **Docker Hub image pulls**, not users, downloads by unique people or
  installations. State that it excludes GHCR; do not infer a combined total.
- Record the exact observation time/count in the release outcome. Do not claim
  a growth percentage unless both dated counts and the comparison are verified.
- If the live count cannot be verified, record that gap and omit a new milestone
  claim rather than inventing a value or presenting an old figure as current.

### Validate the public version and notes

Validate the selected tag using the direct ESM command, which avoids npm flag
forwarding differences on Windows:

```bash
node scripts/check-release-candidate-version.mjs --tag vX.Y.Z-beta
```

Keep release notes readable: user-visible changes, required action, known limits,
and a changelog link. Substantial releases need enough detail to explain every
changed system without repeating development chronology. The publication
assembler includes the first matching-version section of `RELEASE_NOTES.md`
before its generated evidence; it rejects missing, empty or mismatched notes.
Use third-level headings inside that release section and links that also work
from GitHub Releases. Review the assembled body before freezing the candidate.
Include charts or percentages only when measured, with a
denominator and evidence. Do not invent reliability or speed scores. Compose's
documented `latest` update channel is separate from the source-version marker;
do not automatically replace every image reference during a version bump.

## 2. Pass source and image checks

Run the current checks; a prior successful run is not evidence for new changes:

```bash
npm run lint
npm run test:ci
npm --prefix server run lint:knip
npm audit
npm --prefix server audit
npm --prefix client audit
```

`test:ci` includes preflight, type checking, backend/frontend CI tests, ESM
checks and the coverage ratchet. Both coverage reports must be fresh. Targeted
tests alone do not replace the full release suite. Inspect advisory findings;
do not blindly apply `npm audit fix --force`, suppress a scanner, or lower a
coverage threshold to make a release green.

`test:ci` does not run Knip, but CI does: run it so an unused export does not
first fail on the pushed commit. Run server Jest suites through
`server/scripts/run-jest.mjs`, as `CLAUDE.md` describes. On Windows, the
`node24SecurityRuntime` case "DNS rejects embedded NUL input" fails locally
and passes on Linux CI. Record it rather than treating it as waived. Rerun a
suspected load flake alone and record the result.

### One-release npm exception and mandatory follow-up

The maintainer explicitly accepted the moderate `ip-address` finding bundled
inside npm 12.2.1 for **v0.49.3-beta only** on 2026-10-23
([decision and evidence](../../docs/architecture/release-0.49.3-beta-outcome.md)).
This does not waive application audit gates, high/critical findings, scanners,
installer policy or any other release check. Keep the separate CLI finding and
runtime-image exposure visible; do not describe it as remediated or unreachable.

On 2026-11-02 the maintainer separately and explicitly accepted the same moderate
residual finding for **v0.49.4-beta only**, conditional on every other fresh gate
passing ([decision and evidence](../../docs/architecture/release-0.49.4-beta-outcome.md)).
This supersedes the previous hold for that exact release; it is not remediation
and grants no deployment authority. Keep all other release checks unchanged.

The finding was closed for v0.49.5-beta: the pinned npm 12.2.2 resolves
bundled `ip-address` 10.7.5 in the local and Linux builder copies, and the
production image has no global package-manager paths
([release outcome](../../docs/architecture/release-0.49.5-beta-outcome.md),
[toolchain outcome](../../docs/architecture/npm-12-2-2-security-outcome.md)).
For every later release, check the actual installed parser resolution again in
the local, CI and Docker copies, not merely a CLI version, workspace override or
audit summary. A new finding needs its own explicit maintainer decision. An
exception never carries forward to another release.

For schema changes, build a uniquely tagged **local verification image**, then
use `IMAGE_NAME` with `db:dump-schema:container`, review and commit the resulting
`database/schema/current.sql`, and run `db:check-schema:container`. Do not generate
the release snapshot from a long-running live database. On PowerShell set
`$env:IMAGE_NAME`; on Bash prefix the command with `IMAGE_NAME=<local-image>`.

- Never run plain `db:dump-schema` or `db:check-schema`: they first dump or
  verify the live Compose database. Use only the `:container` variants.
- Always set `IMAGE_NAME` to a disposable tag such as
  `classifarr:schema-snapshot-local`. The default is `classifarr:test`, which
  may be an existing image. In PowerShell, also clear `DUMP_CONTAINER`
  (`Remove-Item Env:DUMP_CONTAINER`).
- The snapshot must be in its fresh-install form. PostgreSQL 18 re-reads some
  definitions differently, such as a varchar `IN (...)` list. So after the dump,
  repeat `db:check-schema:container` until a run leaves the file unchanged.
  Compare the SHA-256 of `database/schema/current.sql` before and after each
  run. Do not rely on the exit code or the "check passed" message: both can
  report success while the file is being rewritten.
- Update the `database/schema/current.sql` digest in
  `server/src/scripts/inventoryWriterCompatibility/ownershipReview.json`, then
  run `npm run inventory:ownership:check`.
- Remove the disposable image afterwards.

Run `docker:smoke:pgss` against that verification image. Require fresh startup,
extension-file recovery, the supported PostgreSQL upgrade path and cleanup.
Never attach live appdata to these tests. Container verification and host schema
checks are distinct; use the same image identity throughout an image claim.

Keep Docker work inside Classifarr's own disposable resources:

- Do not use, rebuild or replace the maintainer's running local `classifarr`
  container. Do not wipe its `./data` appdata or retire its images.
- Leave other projects' containers, images and volumes alone, and do not prune
  the shared build cache. Housekeeping follows the
  [artifact maintenance skill](../../.agents/skills/classifarr-artifact-maintenance/SKILL.md).
- Build images in the main session, not in delegated subagents.
- Ask before compacting the Docker VM disk.

For installation and routing evidence, use the existing isolated runners:

Commit any fixes before the frozen run: it requires a clean checkout throughout.
Do not edit the source during a rehearsal or reuse receipts after changing it.

```bash
node scripts/run-runtime-installation-acceptance.mjs
node scripts/run-frozen-release-rehearsal.mjs --no-cache
```

Review both receipts, not just exit codes. CI installation acceptance requires
same-source, same-run/attempt, same-candidate-image evidence, all installation
checks and all eight routing phases. Frozen installation rehearsal covers the
saved-template/resource-soak contract in its runner. Require cleanup; disclose
unsupported architectures or skipped scenarios. Local results are not signed
published-image evidence. Do not fabricate GitHub environment variables to
turn local evidence into a CI receipt.

When relevant, also run the production-policy browser check
(`npm --prefix client run test:browser:production-policy`) and the isolated
AI provider-fault check (`npm run test:integration:ai-provider-fault-compose`).
For model-quality changes, follow [local AI evaluation](../../docs/local-ai-policy-sweep.md)
and the [comparison contract](../../docs/architecture/ai-classification-evaluation-trend-baseline.md).
Paid or live-provider evaluation needs separate authority. Never publish raw
evaluation payloads, credentials, local media metadata, or operator reports.

Complete the [security checklist](../../docs/SECURITY_CHECKLIST.md), including
route authorization under `server/src/routes/`, sanitized errors, no tracked
secrets, and restricted workflow permissions. Record the exact source SHA,
image IDs, commands, outcomes and remaining gaps in a separate outcome document.

## 3. Review main and publication controls

Commit reviewed changes on `main`, push only that branch, and check the runs for
the exact pushed SHA. Commits are SSH-signed through 1Password, so the
maintainer must be present. Never bypass signing (`--no-gpg-sign`,
`-c commit.gpgsign=false`). If signing fails with "failed to fill whole buffer",
stop and ask the maintainer to unlock 1Password before retrying. Release tags
are annotated with `git tag -a`; as of v0.49.6-beta they are not signed. Write
commit messages to a file and use `git commit -F <file>`; PowerShell
here-strings piped to `-F -` are unreliable. Use `gh run list --commit <sha>` and
`gh run watch <run-id> --exit-status`. Require applicable CI, OSV, CodeQL,
secret-scanning and image-scanning checks to pass; identify any intentionally
skipped job rather than treating it as passed.

Before creating a tag, verify repository controls in GitHub:

- Immutable releases enabled.
- `release-publication` and `release-acceptance` environments restricted to
  `v*` tags, without administrator bypass.
- Independent approval where a second maintainer is available. Do not claim
  reviewer separation for a single-maintainer setup.
- Required registry credentials available to the tag workflow only; read-only
  verification jobs do not receive registry publication credentials.

These are repository settings, not guarantees made by YAML. Record what was
actually inspected. Green tests do not grant permission to tag or publish.

Manual Docker Hub retention cleanup is a separate operation: select `mode=cleanup`
and dispatch from a `v*` release tag containing the tag-only guard, never from
`main`. Do not run cleanup as a release verification test. The guard does not
retroactively alter historical tagged workflows or replace secret-access controls.

### Ask for the publication choices before tagging

Ask the maintainer two choices for every release, and record the answers in the
release design:

1. **GitHub Latest badge.** By default a `-beta` tag publishes as a prerelease
   without the Latest badge. The maintainer chose full-release status, keeping
   the beta identifier, for
   [v0.49.5-beta](../../docs/architecture/release-0.49.5-beta-design.md),
   [v0.49.6-beta](../../docs/architecture/release-0.49.6-beta-design.md),
   [v0.49.7-beta](../../docs/architecture/release-0.49.7-beta-design.md) and
   [v0.50.0-beta](../../docs/architecture/release-0.50.0-beta-design.md).
2. **Automatic Docker Hub retention.** By default `cleanup-old-releases` keeps
   the newest five version tags and deletes older ones after promotion. Read
   the live tag list and tell the maintainer exactly which tags it would
   delete. The maintainer chose to skip it for v0.49.6-beta,
   v0.49.7-beta and v0.50.0-beta.

Both exceptions are scoped to one exact tag, and the current scope is
`v0.50.0-beta`. A new tag gets the defaults unless the scope is moved. To repeat
a choice, retarget the exact tag in all of the following, in one reviewed
`main` commit before tagging, and let CI pass on that SHA:

- `.github/workflows/ci.yml`: the release step's `RELEASE_TAG` check, and the
  `cleanup-old-releases` `if:`.
- `server/src/scripts/checkReleaseCandidatePublicationWorkflow.mjs` and its
  test, `server/src/__tests__/scripts/checkReleaseCandidatePublicationWorkflow.test.mjs`.
- `server/src/scripts/checkRuntimeInstallationWorkflow.mjs`.

Search the repository for the previous tag to catch any new copy. Deleting
GitHub release pages after publication is a separate, explicitly approved
cleanup. Archive them first, as in the
[v0.49.5-beta outcome](../../docs/architecture/release-0.49.5-beta-outcome.md).

## 4. Publish only the approved tag

Only after explicit approval, all pre-tag gates pass and the chosen version is
unused, tag the exact reviewed commit and push that one ref:

```bash
git tag -a vX.Y.Z-beta <approved-source-sha> -m "vX.Y.Z-beta: concise release title"
git push origin refs/tags/vX.Y.Z-beta
```

Do not push all local tags. Do not manually run `gh release create` or publish
a replacement image to bypass the workflow. Tag CI performs this chain:

| Gate | Required evidence |
| --- | --- |
| Source and installation | Full CI plus same-image installation/routing receipt |
| Provider fault | Fresh bounded disposable provider-fault receipt |
| Image publication | GHCR/Docker Hub index digest with verified provenance |
| Published consumers | Digest-only health smoke, native AMD64/ARM64 routing, and scheduled recovery on the tested arm64 child |
| Evidence assembly | v4 record bound to source, digest and current run/attempt |
| GitHub publication | Attested evidence asset, draft publication, release verification |

Published routing independently verifies the signed index, selected child
manifest and pulled image identity, then reuses the isolated upgrade/crash
fixture. The arm64 job also runs fresh-only scheduled recovery on the same
inspected image ID. Both architecture jobs must pass. Missing, stale (over six hours),
wrong-run, failed-cleanup or unexpected-provider-write receipts block evidence
assembly. An approval delay that ages evidence out requires fresh tests, not
editing timestamps. Historical v1–v3 assets remain readable. New publication
and promotion with the current workflow require v4 evidence.
[Release arm64 recovery design](../../docs/architecture/published-arm64-recovery-gate-design.md)

`docker-release` publishes the version tag only (`latest=false` explicitly).
After both published-consumer gates and verified immutable GitHub publication,
`promote-published-latest` advances the original digest in GHCR and Docker Hub.
Both registry graphs and current-alias provenance must pass before any write.

**Current limitation:** the registries cannot update atomically. A partial
failure blocks success and retains per-registry progress; it does not undo a
successful write. Version tags remain pullable before the consumer checks.
See [promotion design](../../docs/architecture/release-image-promotion-design.md).

## 5. Verify or stop

Watch the exact tag run, then verify its published result before announcing
the release. Supply the approved source SHA, published index digest from the
image build, and the exact GitHub run ID and attempt:

```bash
gh run watch <tag-run-id> --exit-status
node scripts/verify-published-release.mjs --tag vX.Y.Z-beta \
  --source-revision <approved-source-sha> --digest <published-index-digest> \
  --run-id <tag-run-id> --run-attempt <tag-run-attempt>
```

The verifier authenticates the immutable GitHub release and its v4 asset,
binds the signed routing and scheduled recovery receipts to the requested
attempt, and checks the successful routing, publication and promotion jobs.
It reads both registries' version tags and `latest` before and after checking
the index and matching the child and config digests to the signed native
receipts. The bounded JSON result reports observations
at that time. Keep it with the release evidence. The existing promotion dry
run checks write eligibility and can pass while an older image is at `latest`.
[Verification design](../../docs/architecture/published-release-verifier-design.md)

On failure, stop announcement and inspect the exact failed job. Do not delete
or retarget a tag just because GitHub release publication failed: registry
images may already be public. Rerun unchanged transient failures with fresh
same-attempt evidence, or fix on `main` and use a new approved version.
Rerun the full tag workflow when receipts must be refreshed; retrying only the
publication job retains earlier-attempt artifacts and must fail validation.
Never modify an immutable published release or reuse its tag.

For a failed or partial promotion of a verified v4-evidence release, use
**Promote Published Release Image Alias** only with explicit promotion approval.
Dispatch from that release tag (`--ref vX.Y.Z-beta`) with matching
`source_tag=vX.Y.Z-beta`, not from `main`: the protected environment admits tags.
The retry verifies immutable release/asset provenance and the full v4 record,
preserves the exact indexes, and checks both registries. It skips already-correct
writes. A newer current source, missing alias, broken graph, unknown provenance,
or historical v1–v3 evidence in the current workflow is a hard stop. Do not force or rebuild an
image to bypass it; missing-alias bootstrap needs a separately reviewed repair.
Keep the retry result and registry observations with the original signed asset.
The automatic verifier requires successful jobs from the tagged attempt and
cannot turn a manual retry into evidence that the original promotion passed.
For incomplete image graphs follow the
[retirement assessment](../../docs/architecture/published-image-release-retirement.md).
GHCR retention is read-only inventory plus review, not generic package-version
deletion: [manifest retention](../../docs/architecture/ghcr-manifest-retention-inventory.md).

## 6. Deployment is a separate decision

After an approved deployment, dispatch **Release Installation Evidence** from
the exact deployed release tag and follow the
[installation acceptance procedure](../../docs/architecture/release-acceptance-assembly.md).
This is operator evidence, not an automatic inspection of every NAS or permission
to retire compatibility code.

The maintainer's production instance on Unraid is read-only for release work.
Read-only diagnostics such as `psql` with `default_transaction_read_only=on`
are allowed. Restarting, updating, changing settings (including `ALTER SYSTEM`)
or changing data each need the maintainer's explicit approval for that action.

If a local no-cache rebuild is explicitly requested, first inspect the active
Compose project, overrides, mounts, backups and working-tree provenance. Use the
same Compose files/project on both steps and retain the current exact image before
its mutable tag is rebuilt (local rebuild procedure updated 2026-10-13):

```bash
node scripts/docker-compose-smart.mjs build --no-cache --require-provenance --protect-running-image classifarr
node scripts/docker-compose-smart.mjs up -d --no-build --no-deps --pull never --force-recreate --wait --protect-running-image classifarr
```

Run the second command only if the build succeeded and the selected project is
the intended deployment. Protection verifies the retained image after building
and before replacement; record its exact ID/tag with the separate consistent
appdata/database backup. Stop on missing or conflicting rollback evidence; do not
silently substitute an older image. A retained image is not a database restore or
proof of downgrade compatibility. See the
[rollback protection guide](../../docs/architecture/local-docker-rollback-design.md).
Do not run `down` first, delete volumes, or reset
ownership to silence warnings. Recheck health/readiness, startup logs, resource
limits and relevant recovery behavior afterward. A local build is not the
published release digest and must be reported as such.

## References

- [GitHub immutable releases](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases)
- [GitHub artifact attestations](https://docs.github.com/en/actions/concepts/security/artifact-attestations)
- [Docker image digests](https://docs.docker.com/dhi/explore/security-concepts/digests/)
- [Native GitHub-hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)
