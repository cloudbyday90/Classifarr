# Classifarr GHCR fixture upload denial outcome

The December 2, 2026 Eastern time rehearsal verified that a GitHub Actions
job with `packages: read` could read the existing private fixture and that
GHCR explicitly denied that same job's empty upload request. The job
returned `upload_denied` after verifying the pinned digest with the bearer
used for the upload request. Anonymous reading was also denied.
[Upload denial design](classifarr-ghcr-upload-denial-design.md) ·
[Hosted run](https://github.com/cloudbyday90/classifarr-release-rehearsal/actions/runs/47023916181) ·
[Hosted job](https://github.com/cloudbyday90/classifarr-release-rehearsal/actions/runs/47023916181/job/143972097619)

| Evidence | Verified result |
| --- | --- |
| Private package | `ghcr.io/cloudbyday90/classifarr-release-rehearsal-fixture-private-v1` (`17532693`) |
| Linked signer | `cloudbyday90/classifarr-release-rehearsal` (`1481208656`) |
| Existing tag | `run-47004470272-1` |
| Manifest digest | `sha256:9880d4728d24c6fdefacd093d7ab6be3393d86d32b40f7fd8e5699cb45f3a0c3` |
| Signer revision | `02b078d894c76d3d8bceaaec1d875a511b5605a6` |
| Run, attempt, and job | `47023916181`, `1`, `143972097619` |
| Job permission in the runner log | `Packages: read` |
| Registry observations | Authenticated tag and digest reads passed. Anonymous pull and the empty upload start were denied. |

The run sent no blob data, manifest, or tag update. The receipt records
the explicit denial decision without the raw response or session details.
The sole job succeeded and the workflow was
manually disabled. The original publisher and the GET-only readback also
remain manually disabled, with their previous run counts. No image or
release was published during this check.

Local checks passed 30 focused tests and workflow lint. The dependency
tooling suite passed 312 tests and skipped its Linux-only WASI check on
Windows. The tests cover both denial points, ambiguous responses, exact
source and digest verification, and the failure and cleanup paths if an
empty session opens.
[Regression tests](../../scripts/__tests__/ghcr-rehearsal-scope.test.mjs)

For the hosted signed-copy rehearsal, review a writer policy that binds
the exact private target and signer, then validate the source build proof
and destination copy attestation with separate write and verification jobs.
This run supplies the reader permission evidence for that review. It leaves
the original publishing rehearsal's result and publication rules intact.
[Staged copy attestation outcome](classifarr-staged-copy-attestation-outcome.md)

The next batch qualified the two-proof reader locally and kept its hosted
template disabled while the owner-controlled signed source is prepared.
[Staged copy reader outcome](classifarr-ghcr-staged-copy-reader-outcome.md)
