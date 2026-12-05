# OCI custody completion recovery outcome

On December 5, 2026, the disposable Linux amd64 rehearsal used Node 24.22.3 from
`sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5`
and authenticated Distribution 3.1.2 from
`sha256:52b489ad8e6f40d1a676702e3ce398ec796ce38f08fbb786e1f324baa12d84b8`.
[Design and tradeoffs](classifarr-oci-custody-completion-design.md)

| Check | Observed |
| --- | --- |
| Independent witness | The observer saw the pending checkpoint before admission and reopened its signed receipt from a separate SQLite volume after commit. OS checks verified read-only custody, and the controller could neither read the signing key nor write the receipt. |
| Loss before evidence | After killing the admission writer, the queued job and both current heads were present. A fresh controller left the checkpoint pending while the receipt slot was empty. |
| Loss after evidence | The controller verified the saved receipt and was killed with `SIGKILL` before finalization. Two fresh controllers reached the finalization barrier with only the sealed launch and durable state. One advanced the checkpoint. The other and a subsequent retry reported refusal. |
| Incorrect evidence | The exact saved receipt could not finalize a separate pending checkpoint with the same scope and intent, or finalize under a different observer key. A genuine receipt with both custody files restored to the older head also left the checkpoint pending. |
| Registry effects | The gateway resumed exact index reads with the verified checkpoint and current pair. Distribution counted seven index GETs, five alias GETs, one attempted and accepted index PUT, and zero alias PUTs. The original index dispatch stayed held without its acknowledgement. |

Run the focused case with `npm run test:local:protected-supervisor` and both
pinned images cached locally. The rehearsal covers a serialized admission and
controller process loss with the observer journal available and custody writers
idle through finalization. A retry after completion returns the same refusal
as any attempt against a current checkpoint.

The focused case passed in 17 seconds. All 26 integration cases passed with
two test files running at a time. Receipt conformance passed 156 Node and six
Python checks. Fixture containers and their disposable volumes were removed.

## Next recommendation

Kill the observer after its post-commit verification and before receipt
insertion. Verify that a fresh controller keeps the checkpoint pending, then
test the opposite boundary after insertion and before the observer's reply.
Use those results to evaluate what independent, durable commit evidence could
support recovery when the observer exits before saving.
