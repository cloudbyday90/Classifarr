# Classifarr single-target publisher outcome

The December 4, 2026 rehearsal exercised the single-target draft at
[PR #602](https://github.com/cloudbyday90/Classifarr/pull/602) through one
worker and two independent signing keys. The two disposable repositories
used the same image digest and version tag and distinct signed build proofs.
[Design and tradeoffs](classifarr-single-target-publisher-design.md)

| Check | Observed result |
| --- | --- |
| Two enrolled producers | Three writes per repository produced six receipts. A separate read hashed the exact saved bytes before settlement. Replay after restart returned the saved receipt. |
| Wrong authority | Both signed target swaps, an unenrolled repository, a wrong signing key, altered workflow identity, and a changed artifact digest produced zero job records and zero staging or registry calls. |
| Ordering and identity | A second build attempt had a different request ID and was refused for the already-held effect identity. Promotion required settled version and attestation receipts for the same build, including when those bytes were already present at the registry. |
| Lost response and restart | If a reply was lost after an effect, the target stayed held and the other repository could proceed. A subprocess that exited after committing a permit could not obtain another. |
| Pause and readback | Pause before dispatch preserved queued work. An inexact readback produced no successful receipt. An exact existing reference could be recorded as already present without a write. |
| Restore | The current independent witness refused a stale queue file. |

The receipt gate passed 144 Node checks and six Python checks. Nine Node
checks exercised the new worker. The rehearsal used on-disk SQLite,
separate Node processes, real signed OCI fixture bytes, and in-memory
registry adapters. The receipt format is local evidence. Hosted admission,
live registry semantics, and joint restore of store and witness remain
outside this qualification.

```text
npm run test:tooling:release-receipts
```

## Next step

Test the same one-target worker against two disposable OCI Distribution
registries. Qualify exact manifest and attestation readback, and verify that
a lost response after a real registry write stays held across restart.
[OCI registry rehearsal outcome](classifarr-single-target-registry-rehearsal-outcome.md)
