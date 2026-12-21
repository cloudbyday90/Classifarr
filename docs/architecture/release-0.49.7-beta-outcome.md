# v0.49.7-beta release outcome

GitHub published [v0.49.7-beta](https://github.com/cloudbyday90/Classifarr/releases/tag/v0.49.7-beta)
on December 20, 2026 at 22:12:46 UTC. The immutable release has the Latest
badge. At 22:15:25 UTC, the published-release verifier confirmed that the
version and `latest` pointed to the same image index on Docker Hub and GHCR.
Production deployment remains pending. See the [design](release-0.49.7-beta-design.md)
and [changelog review](release-0.49.7-beta-changelog-review.md).

## Published identity

| Subject | Identity |
| --- | --- |
| Main and peeled tag | `87f428d2530446b9d21a6834b58816114a673bcd` |
| Annotated tag object | `8818f4e24f24c161ec078ac38edde154c0e2c551` |
| GitHub release | `490454129`, immutable full release with the beta identifier |
| Tagged CI | [50681787275, attempt 1](https://github.com/cloudbyday90/Classifarr/actions/runs/50681787275/attempts/1) |
| [Image build](https://github.com/cloudbyday90/Classifarr/actions/runs/50681787275/job/156398692753) index on GHCR and Docker Hub | `sha256:3c7008a1afc9a5d3bfab153ad4aac708c63c13ff91fab42b89b9cf7ddde556b3` |
| [Attested v4 evidence](https://github.com/cloudbyday90/Classifarr/releases/download/v0.49.7-beta/v0.49.7-beta-evidence.json) | Asset `912785287`, 6,860 bytes, `sha256:9e25c90f499877678af77eb91b20334caa6428b7abb44bb32bb254a05e9c0e79` |

| Native consumer | Manifest digest | Config digest and tested image ID |
| --- | --- | --- |
| linux/amd64 | `sha256:303bd4ea7aa7b4ffbb76814f3bbe1106a0723dd0d98a7c4ab6690d9d15c2b854` | `sha256:cb451d4164ef61620a8e41262228b84ca1ee925d0e3feae835d4b94e5b0acb08` |
| linux/arm64 | `sha256:5ef220f0732894fdc3b737309a61920663d0a0eb2918819d9982f4e82b4ce5bf` | `sha256:e5e9597a7525edfb731aa101aedf9f5fc043bee4203103e068f3d033a78f34a8` |

Both native routing checks preserved History, completed eight steps, made
zero provider writes and cleaned up. Scheduled recovery on the same arm64
image preserved the checkpoint and completed four tasks. The Unraid profile
ran in isolation. No production container took part.

## Source and CI

[Starting main](https://github.com/cloudbyday90/Classifarr/actions/runs/50644674874)
passed on `23c54209da1e9319f09c1626e965ba4220d8ab6e`. No pull requests were
open. Three SSH-signed commits closed out the previous release and reviewed
the changelog (`6c9c3ea02b07cfa8f3a818081e1bfc9be4570943`), moved the two
publication exceptions (`59675f09ce8e4e250d3c13ce2afdc609e19d7d43`) and
prepared the release at the source above. All three signatures verified.
The maintainer approved the main push, annotated tag creation and tag push
separately. The tag is unsigned, following the release runbook.

All eight workflows on the main push passed on attempt 1. The
[main pipeline](https://github.com/cloudbyday90/Classifarr/actions/runs/50677302519)
passed source checks, database integration, installation and release
acceptance. CodeQL, OSV, Gitleaks, Trivy, native ARM64 recovery, resource
capacity and copyright compliance passed. The tooling tests under copyright
compliance verified npm's executing bundle.

Tag CI repeated the source and installation checks, enforced the isolated
provider fault test and verified both image attestations. The digest smoke
test and both native jobs passed before GitHub publication. Promotion then
advanced both registry aliases. Tag [OSV](https://github.com/cloudbyday90/Classifarr/actions/runs/50681787546),
[Trivy](https://github.com/cloudbyday90/Classifarr/actions/runs/50681787263)
and [Gitleaks](https://github.com/cloudbyday90/Classifarr/actions/runs/50681787280)
passed. OSV ran its full scan and skipped the pull request and merge group
variants. Both pipelines skipped synthetic replay and manual cleanup.
Publication jobs ran only on the tag.

The installation validator matched each downloaded receipt to its acceptance
job's source, run, attempt and candidate image ID. Both passed 12 installation
checks and eight routing checks with zero provider writes and successful
cleanup. The main candidate was `sha256:42396845b01059eb9d8dc56061eb49e680394269624ee5dd6fb23570c4efd15a`.
The tag candidate was `sha256:b29e51b8929b0d38838be5a5ae9a240913d1b7246bbe1aede2a195b20999dbe4`.
These IDs apply to installation tests only.

## Published verification

The build's manifest list and both attestation subjects agreed on the index
digest. The remote tag peeled to the approved source. The downloaded asset's
SHA-256 matched GitHub's digest. Each command below exited 0.

```powershell
git push origin main
git tag -a v0.49.7-beta 87f428d2530446b9d21a6834b58816114a673bcd -m "v0.49.7-beta: History retry tracking and recovery"
git push origin refs/tags/v0.49.7-beta
$env:GITHUB_TOKEN = $null; gh run watch 50681787275 --repo cloudbyday90/Classifarr --interval 60 --exit-status
$env:GITHUB_TOKEN = $null
node scripts/verify-published-release.mjs --tag v0.49.7-beta `
  --source-revision 87f428d2530446b9d21a6834b58816114a673bcd `
  --digest sha256:3c7008a1afc9a5d3bfab153ad4aac708c63c13ff91fab42b89b9cf7ddde556b3 `
  --run-id 50681787275 --run-attempt 1
```

The `classifarr.release.verification.v1` receipt reported `passed` at
`2026-12-20T22:15:25.350Z` with `failureStage: null`. It verified the immutable
release, asset, attestation, native receipts and required jobs. Both
`docker.io/cloudbyday90/classifarr` and `ghcr.io/cloudbyday90/classifarr`
resolved the version and `latest` to the index above before and after
verification. These observations apply to that time.

The maintainer chose to skip automatic retention. The workflow skipped it.
Docker Hub initially reported a count of eight while returning nine entries,
so the list consistency check exited 1. At 22:15:52 UTC individual tag
lookups verified all nine digests (exit 0). Versions v0.49.0-beta through
v0.49.6-beta retained their previous digests, including the three that
retention would have removed, v0.49.0-beta, v0.49.1-beta and v0.49.2-beta.
No release pages or registry tags were deleted.

## Local qualification

Windows used Node 24.22.3 and npm 12.2.2. The release notes record 23,199
Docker Hub pulls at 17:59:51 UTC on December 20, excluding GHCR. Each final
check below exited 0.

- `npm run lint`, `npm --prefix server run lint:knip` and `npm run test:ci`
  passed. The server passed 65,792 tests with three platform skips. The client
  passed 7,931 with two platform skips. The historical Windows embedded-NUL DNS
  failure did not reproduce in the full or isolated run. No waiver was used.
  Server and client line coverage reached 89.37% and 89.73%. All eight
  production browser tests and 185 focused workflow tests passed.
- `npm audit`, `npm --prefix server audit` and `npm --prefix client audit`
  found no issues. Local, Linux builder and CI npm copies resolved
  `ip-address` 10.7.5 through `socks`. The production image lacked global
  npm and npx. The tooling suite passed after the process selected the
  installed PowerShell executable in place of the Windows Store alias.
  The local provider test first refused to overwrite a prior receipt. After
  preserving that receipt, the full rerun passed against the approved SHA.
- With `DUMP_CONTAINER` cleared and `IMAGE_NAME` set to
  `classifarr:schema-0497-87f428d25-20261220`, `npm run db:dump-schema:container`
  and `npm run db:check-schema:container` included all four migrations through
  `20261219_180000`. Before and after each command, the snapshot SHA-256
  was `4af833e77cb2f568189bd8cf5e19b618ea91c18679be39e9ca589134d53d659d`.
  The ownership digest already matched. `npm run inventory:ownership:check`
  found no unreviewed drift. Its production compatibility flag remains false.
  `npm run docker:smoke:pgss` covered fresh startup, stale configuration
  recovery and PostgreSQL 17 to 18 upgrade.
- `node scripts/run-runtime-installation-acceptance.mjs` passed on
  `sha256:a0cd71ccd6dc6497b6660eed3fa0f71c6b3ecb14994189926faf79da6c999051`.
  Fresh and upgraded databases reached PostgreSQL 18.7 with 347 migrations.
- `node scripts/run-frozen-release-rehearsal.mjs --no-cache` passed on
  `sha256:5d407f1e3f0f4e82c078cd68ae540b014107aca9d60d3748033d688b163aceee`.
  Standard, Unraid and custom profiles each passed 12 checks. The same image
  completed 1,600 synthetic items, 20 queue recoveries and eight provider
  recoveries under 2 CPUs, 2 GiB and 128 PIDs. Sampled peaks were 472.15 MiB
  and 61 PIDs. Cleanup passed.

## Review limits and deployment

The security checklist review covered authorization, error handling,
credential handling, runtime and dependency checks. The existing webhook
compares a shared secret with a constant-time comparison for equal lengths.
The checklist's request-body HMAC assertion remains unconfirmed. Both
release environments admitted only `v*` tags with admin bypass disabled.
The reviewed workflows use the Docker Hub write token for tag operations,
but it is stored at repository scope. One write-capable human collaborator
was visible. No independent reviewer sign-off was recorded.

No deployment or production setting changed. The handoff estimates that
evidence for six retried History rows expires around January 12, 2027.
A separately approved deployment by January 8 would leave time for the
daily check and a repeat pass. The WAL timing measurement remains untouched.
