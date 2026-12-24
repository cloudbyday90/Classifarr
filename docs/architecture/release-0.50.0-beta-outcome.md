# v0.50.0-beta release outcome

GitHub published [v0.50.0-beta](https://github.com/cloudbyday90/Classifarr/releases/tag/v0.50.0-beta)
on December 24, 2026 at 11:43:50 UTC. The immutable release has the Latest
badge. At 11:48:37 UTC, the published-release verifier confirmed that the
version and `latest` pointed to the same image index on Docker Hub and GHCR.
Production deployment remains pending. See the [design](release-0.50.0-beta-design.md)
and [changelog review](release-0.50.0-beta-changelog-review.md).

## Published identity

| Subject | Identity |
| --- | --- |
| Main and peeled tag | `1ca77209267de666a250d58f141ab49353ede6df` |
| Annotated tag object | `fe3b02cfda3820979404b812a2b55963d7c38934` |
| GitHub release | `496038474`, immutable full release with the beta identifier |
| Tagged CI | [51570011062, attempt 1](https://github.com/cloudbyday90/Classifarr/actions/runs/51570011062/attempts/1) |
| [Image build](https://github.com/cloudbyday90/Classifarr/actions/runs/51570011062/job/159401758266) index on GHCR and Docker Hub | `sha256:aacd1c999066eff8683ef389c948d921f487f7248af95011e08565a3fe08bb9f` |
| [Attested v4 evidence](https://github.com/cloudbyday90/Classifarr/releases/download/v0.50.0-beta/v0.50.0-beta-evidence.json) | Asset `934187814`, 6,860 bytes, `sha256:e6a1c04851bd0ade37502d836ba36e476e6b5727025fc71af0e7662e96b8f564` |

| Native consumer | Manifest digest | Config digest and tested image ID |
| --- | --- | --- |
| linux/amd64 | `sha256:b9afba783ce12a94e91d3e7d2d64bb3595db073991c6531867a288afbe75be5a` | `sha256:5ca6ef7ab3460ed176ab745bc53fd638505f4a606d7f4865736d2d17220f84da` |
| linux/arm64 | `sha256:d543b64f0b3418fa1021ab9ca586b692fa74f6109f598b1b38f7245c2bce8ad7` | `sha256:7aba931f059d8887f51a0cdcc4b8cf79e3176fa4fc31f3b342225964c5ed8ee5` |

Both native routing checks preserved History, completed eight steps, made
zero provider writes and cleaned up. Scheduled recovery on the same arm64
image preserved the checkpoint and completed four tasks. The Unraid profile
ran in isolation. No production container took part.

## Source and CI

Two signed commits followed `cb89ea1439de7b7bed8b31b480107064f0f71472`, the last
commit in the changelog review: `aaac2d0c75ccace3510e9dd90185e6331c104698` moved
the two publication exceptions to this tag, and the source above prepared the
release. The maintainer approved the main push and the tag separately. The tag
is unsigned, following the [release runbook](../../.agent/workflows/release.md).

All eight workflows on the main push passed on attempt 1:
[main pipeline](https://github.com/cloudbyday90/Classifarr/actions/runs/51477939693),
CodeQL, OSV, Gitleaks, Trivy, native ARM64 recovery, resource capacity and
copyright compliance. On the tag, the pipeline,
[OSV](https://github.com/cloudbyday90/Classifarr/actions/runs/51570011633),
[Trivy](https://github.com/cloudbyday90/Classifarr/actions/runs/51570011093) and
[Gitleaks](https://github.com/cloudbyday90/Classifarr/actions/runs/51570011162)
passed. Both pipelines skipped synthetic replay and manual cleanup. The
publication jobs ran only on the tag, which also skipped automatic retention.

Both CI installation receipts name the source above and their own run and
attempt. Each passed 12 installation checks and eight routing checks with zero
provider writes and successful cleanup. The main candidate was
`sha256:efdaadfa3941e066e912fff4040459479926d2847df5818e7e9e31687c985df5`. The tag
candidate was `sha256:07aca1daace1c9783df9e43206c10f3cbf28623215e3596d7d4105eafb3ee868`.
These IDs apply to installation tests only.

## Published verification

The build's manifest list and both attestation subjects agreed on the index
digest. The remote tag peeled to the approved source. The downloaded asset's
SHA-256 matched GitHub's digest. This command exited 0:

```powershell
$env:GITHUB_TOKEN = $null
node scripts/verify-published-release.mjs --tag v0.50.0-beta `
  --source-revision 1ca77209267de666a250d58f141ab49353ede6df `
  --digest sha256:aacd1c999066eff8683ef389c948d921f487f7248af95011e08565a3fe08bb9f `
  --run-id 51570011062 --run-attempt 1
```

The `classifarr.release.verification.v1` receipt reported `passed` at
`2026-12-24T11:48:37.259Z` with `failureStage: null`. Both
`docker.io/cloudbyday90/classifarr` and `ghcr.io/cloudbyday90/classifarr`
resolved the version and `latest` to the index above. These observations apply
to that time.

The maintainer chose to skip automatic retention. After publication, Docker Hub
listed ten tags: `latest` and v0.49.0-beta through v0.50.0-beta. That includes
v0.49.0-beta through v0.49.3-beta, which retention would have removed. No
release page or registry tag was deleted.

## Local qualification

Windows used Node 24.22.3 and npm 12.2.2 for the test suites, gates,
installation acceptance and rehearsal. The release notes record 23,467 Docker
Hub pulls at 00:09:22 UTC on December 24, excluding GHCR.

- Lint, Knip, type checks, policy gates, the migration checks and the three
  audits passed, with 0 vulnerabilities. The server passed 67,783 tests with
  three skips and the client passed 8,203 with two skips. Line coverage was
  89.23% and 90.05%, and the coverage ratchet passed.
- The first full run started every suite at once and overloaded the machine. One
  client lint suite exceeded its 10-second setup limit, so no client coverage
  was written. Client tests and the ratchet passed when run again alone.
- `esm:check-static-imports` found one dynamic import in a migration runner test
  already on main. `aaac2d0c7` fixed it. The local `test:ci` runs this gate,
  but CI does not.
- `npm run db:check-schema:container` passed. `npm run db:dump-schema:container`
  failed all three times: once at its first Docker check, during that overloaded
  run, and twice because its container never became ready. See
  [schema snapshot on Windows](#schema-snapshot-on-windows). The snapshot's
  SHA-256 stayed `f3ceb882b6cef567fd30a06295eb88df5664cfcd2deddfa2dcf3074f11fb24b6`.
- `npm run docker:smoke:pgss`, all eight production policy browser tests and
  207 focused authentication and log privacy tests passed.
- The provider fault test passed on the approved source. Its first run could not
  save a receipt because the v0.49.7-beta one was still there. The rerun passed
  after that receipt was renamed.
- `node scripts/run-runtime-installation-acceptance.mjs` passed on
  `sha256:91cff77998e30860c06af79baf823fb0912296ea5639a821b775f27d7e5fcf01`.
  Fresh and upgraded databases reached PostgreSQL 18.7 with 349 migrations.
- `node scripts/run-frozen-release-rehearsal.mjs --no-cache` passed in 128 minutes on
  `sha256:25475070f01a6c46029e019d5ced9f809f0cefc19eb2f6f75e8807efa703d160`.
  The standard, Unraid and custom profiles each passed 12 checks. The same image
  completed 1,600 synthetic items, 20 queue recoveries and eight provider
  recoveries under 2 CPUs, 2 GiB and 128 PIDs. Sampled peaks were 493.09 MiB and
  63 PIDs. Cleanup passed.
- The isolation and restore recovery drills, which CI does not run, last passed
  on `cb89ea143`. No startup code changed after it.

### Schema snapshot on Windows

The schema commands mount a Windows folder as the container's data folder. In a
separate test, 12 fresh containers started that way, four at a time. Six exited
and two were not healthy after four minutes. The logs of the six show PostgreSQL
file reads and writes failing with `Out of memory`. Eight containers of the same
image on Docker volumes all became healthy without that error. That points to
Docker Desktop's Windows file sharing, not the image. The schema commands omit
the container's log, so their own failures were not read directly.

`scripts/dump-schema.mjs` and `scripts/check-schema-snapshot.mjs`, which the
container commands call, then passed against a container on a Docker volume and
left the snapshot unchanged. If the container commands fail this way again, read
the container's log and repeat them on a volume.

## Review limits and deployment

The [security checklist](../SECURITY_CHECKLIST.md) review found no regression.
The new upgrade routes need an administrator access session, refuse API keys and
are rate limited. The webhook compares a shared secret in constant time; the
checklist's mention of an HMAC does not match that code, as in the previous
release. Both release environments admit only `v*` tags with admin bypass
disabled. The Docker Hub write token is stored at repository scope. One
write-capable collaborator was visible, and no independent reviewer signed off.

No deployment or production setting changed. The first release that converts
tables waits for seven clean days of this one on the production instance
([pilot entry list](uuidv7-phase-0-outcome.md#pilot-entry-list)).
