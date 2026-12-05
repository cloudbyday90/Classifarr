# OCI custody commit acknowledgement loss outcome

On December 5, 2026, a disposable Linux amd64 runner used Node 24.22.3 from
`sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5`
and authenticated Distribution 3.1.2 from
`sha256:52b489ad8e6f40d1a676702e3ce398ec796ce38f08fbb786e1f324baa12d84b8`.
[Design and tradeoffs](classifarr-oci-custody-commit-design.md)

| Check | Observed |
| --- | --- |
| Commit before writer loss | The alias effect was absent before admission. The fixture killed the writer after the existing `admit` call returned and before it sent the job result. |
| Fresh read before replay | Both custody heads had advanced and matched each other. A fresh read verified one queued job with the exact signed request bytes and identities, no owner, no attempt and no receipt. |
| Concurrent replay | Two fresh writers replayed the signed request and returned the same queued job. The saved job and both custody heads matched the first post-crash read even after the publisher tried to claim the job. |
| Registry write hold | The original index job and dispatch binding matched their pre-crash values and still lacked a drain acknowledgement. The gateway read the exact index bytes, refused a repeat PUT and kept alias promotion blocked. Distribution recorded one attempted and accepted index PUT and zero alias PUTs. |

This rehearsal cut off the admission reply after the local commit returned. It
used an isolated fixture volume and temporary registry credentials. Run it
through `npm run test:local:protected-supervisor` with the pinned images cached
locally.

All 26 integration cases passed with two test files running at a time. The
receipt conformance gate passed 156 Node and six Python checks.

## Next recommendation

Restore the pre-admission publisher database and witness one at a time in the
disposable rehearsal. Verify that the already-running gateway detects either
stale copy before forwarding. Reopen the current pair and confirm the committed
alias row and the original registry hold.
