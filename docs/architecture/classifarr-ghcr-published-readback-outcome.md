# Classifarr GHCR published fixture readback outcome

On December 2, 2026 Eastern time, the package administrator's settings view
showed a private fixture linked to the signer, inheritance off, and the
signer as the sole Actions repository with `Write`. The independent
read-only run `47020663624`, attempt `1`, completed successfully at signer
revision `2322fe6c0680ee4f20b14847e28ab859bbe3c221`.
[Readback run](https://github.com/cloudbyday90/classifarr-release-rehearsal/actions/runs/47020663624) ·
[Readback design](classifarr-ghcr-published-readback-design.md)

| Evidence | Verified result |
| --- | --- |
| Fixture package | Private GHCR container package `17532693` |
| Linked source | `cloudbyday90/classifarr-release-rehearsal` (`1481208656`) |
| Original writer tag | `run-47004470272-1` |
| Writer digest, registry headers, and independently hashed bytes | `sha256:9880d4728d24c6fdefacd093d7ab6be3393d86d32b40f7fd8e5699cb45f3a0c3` |
| Anonymous pull | Denied |

The read-only job made authenticated manifest GETs by tag and digest. Both
responses matched the writer digest. The publisher stayed disabled and kept
its previous run count. The readback workflow was disabled after its only
run. The hosted run exercised the exact-source and read-only boundary
tested locally, including refusal of a different source repository or
manifest. No second image or release was published.
[Writer evidence](classifarr-ghcr-hosted-qualification-outcome.md) ·
[Regression tests](../../scripts/__tests__/ghcr-rehearsal-scope.test.mjs)

A separate read-only Actions job subsequently verified upload denial on
the same pinned image. The full rehearsal retains its original link rule.
[Upload denial outcome](classifarr-ghcr-upload-denial-outcome.md)
