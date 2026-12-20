# v0.49.6-beta release outcome

GitHub published [v0.49.6-beta](https://github.com/cloudbyday90/Classifarr/releases/tag/v0.49.6-beta)
on 2026-12-13 at 20:33:45 UTC. The read-only check on December 20 verified
the immutable release and both registries. See the [design](release-0.49.6-beta-design.md)
and [changelog review](release-0.49.6-beta-changelog-review.md).

## Published identity

| Subject | Identity |
| --- | --- |
| Source on main and peeled tag | `4fbb9de9cfc207d0cd9980944f7379770dc8eee4` |
| Annotated tag object | `01e16fd8bc2a2836764b91be82bd34311bc50143` |
| GitHub release | `480783997`, immutable, full release with Latest designation |
| Tagged CI | [49155866613, attempt 1](https://github.com/cloudbyday90/Classifarr/actions/runs/49155866613/attempts/1) |
| [Image build](https://github.com/cloudbyday90/Classifarr/actions/runs/49155866613/job/151220909921) index on GHCR and Docker Hub | `sha256:1292efa5c1745f2cca9dc918fca8c1d9bca480356191e9d14e1e20ec0e305fe2` |
| [Signed v4 evidence](https://github.com/cloudbyday90/Classifarr/releases/download/v0.49.6-beta/v0.49.6-beta-evidence.json) | Asset `876290973`, 6,860 bytes, `sha256:6935b6a6f7c10362d8d256d5129e9fe420a600f041bdf511a65473c442bc22f7` |

The [main run](https://github.com/cloudbyday90/Classifarr/actions/runs/49149812689)
passed build and test, database tests, fresh install and published upgrade,
and the acceptance readout. Main push checks also passed for CodeQL, OSV,
Gitleaks, Trivy, native ARM64 recovery and resource capacity. Tag CI repeated
the source and installation checks, passed provider fault testing, published
the index, ran consumer smoke and native routing, published the release and
promoted the digest. Tag OSV, Trivy and Gitleaks succeeded. Synthetic replay
and manual cleanup were skipped. The maintainer skipped automatic Docker Hub
retention for this tag, preserving v0.49.0-beta and v0.49.1-beta.

| Native consumer | Manifest digest | Config digest and tested image ID |
| --- | --- | --- |
| linux/amd64 | `sha256:b5da9af46f2125ce0316b4d1021494f3fcb4e81071447f12c5483d086d7f930e` | `sha256:04c65940d1105c0fe255af54bb874e22283816796816c1b2f9b74a133297a279` |
| linux/arm64 | `sha256:dfc59d83b0966c02a35206a3db7ae66945851d278176be0b8beaa072576a6bab` | `sha256:937107632801e21906ac1730c8bdccd191e43dde921677aaeb76058fcb16d2da` |

Both signed routing records report zero provider writes and successful cleanup.
Scheduled recovery passed on the same arm64 image, including cleanup.

## Published verification

On 2026-12-20, from clean `main` at `23c54209da1e9319f09c1626e965ba4220d8ab6e`,
the remote tag, Actions attempt, build manifest list and release metadata
agreed on the inputs below. The downloaded asset hash matched GitHub's digest.

```powershell
$env:GITHUB_TOKEN = $null
node scripts/verify-published-release.mjs --tag v0.49.6-beta `
  --source-revision 4fbb9de9cfc207d0cd9980944f7379770dc8eee4 `
  --digest sha256:1292efa5c1745f2cca9dc918fca8c1d9bca480356191e9d14e1e20ec0e305fe2 `
  --run-id 49155866613 --run-attempt 1
```

Exit **0**. The `classifarr.release.verification.v1` receipt reported
`passed` at `2026-12-20T17:51:41.916Z` with `failureStage: null`.
The immutable release, asset, attestation and required jobs matched the tag,
source and attempt. In both `docker.io/cloudbyday90/classifarr` and
`ghcr.io/cloudbyday90/classifarr`, `v0.49.6-beta` and `latest` resolved to the
index above before and after manifest and config verification. This is a
point-in-time observation. No registry writes or deployment were performed
during verification.

## Local qualification on December 13

The preparation record and the retained installation and frozen receipts refer
to the source above. The local checks below were not rerun during closeout.

- The changelog commit `82ad2eb8d87f4518ff46b9a9e29f3b7f4b1c43a4` preceded
  version commit `156d6002f5f3c9dbb7a1156085fc5f0c3c50e057`. The final fix
  bounded native-intent receipt cleanup by both application and database clocks.
  No database migration changed. `node scripts/check-release-candidate-version.mjs --tag v0.49.6-beta` passed.
- Docker Hub reported 22,779 image pulls at `2026-12-13T07:08:02-05:00`,
  excluding GHCR. The [repository count](https://hub.docker.com/v2/repositories/cloudbyday90/classifarr/)
  measures pulls across versions.
- `npm run lint`, preflight, policy gates and type checking passed.
  `npm audit`, `npm --prefix server audit` and `npm --prefix client audit`
  reported zero findings at qualification.
- `npm run test:ci:server` failed on Windows in `node24SecurityRuntime`,
  “DNS rejects embedded NUL input”. The failure reproduced alone. Across
  1,968 suites, 65,478 tests passed, one failed and one was skipped.
  `npm run test:ci:client` passed all 7,780 tests in 492 files. Two earlier
  client fixture timeouts passed in isolation and on the final source.
  ESM and fresh coverage checks passed. Linux CI passed on the exact source.
- `node scripts/run-runtime-installation-acceptance.mjs` passed 12 checks and
  eight routing steps on `sha256:b00117f146f4610d6684ea4580432b8d6f54cc2c4b925610fc9621ff94ecf4c3`.
  The v0.48.4-beta baseline `sha256:dc95fcdd80123b6bbf5b252fec286d9e81fbbc21a1030087c0a44abacd6a187f`
  upgraded from PostgreSQL 18.6 with 222 migrations to 18.7 with 343.
  Routing used baseline `sha256:c26cd6ba725dde9ca884684f9d198b1b014660c92dd2c40d7365e0bde5774877`,
  preserved History, recorded two movie and two TV reads and zero provider
  writes. Cleanup passed.
- `node scripts/run-frozen-release-rehearsal.mjs --no-cache` passed on
  `sha256:04391d16467e66c3df7dec0cf15441528bf10ff737318f310c35f49e24a9ddbc`.
  The 1,925-second soak completed 1,600 unique items, 20 pressure and eight
  provider recovery cases with no final backlog or OOM. Sampled peaks were
  481,185,792 bytes and 61 PIDs under 2 CPUs, 2 GiB and 128 PIDs. Standard,
  Unraid and custom templates passed all 12 checks each, budgets and cleanup.
  An interrupted rehearsal on the superseded version commit was discarded.

## Security checklist and limits

The recorded [checklist](../SECURITY_CHECKLIST.md) review covered A–N.
It recorded the Windows failure above, unchanged authorization for 15 admin
and ten authenticated routes, stricter ID checks, unchanged secret comparison,
encryption, CSP, CORS, CSRF and API key handling, and bcrypt cost 12.
The review found no new scratch files or dynamic SQL inputs. Container
privilege handling stayed unchanged. Workflow actions remained pinned and
the copyright job used read-only contents without persisted credentials.
CI supplied the secret and image scans. No independent human review was
recorded.

Local Node 24.18.1 and npm 12.0.2 differed from pinned 24.22.3 and 12.2.2.
The Windows failure remains recorded without a waiver. Later scheduled
[OSV](https://github.com/cloudbyday90/Classifarr/actions/runs/49956780799)
and dependency update failures on this revision are separate from the
release runs. The next release must repeat the audits and parser checks.
The retained material does not establish historical environment restrictions
or production installation. Local image IDs apply only to those rehearsals.
