# OCI protected supervisor rehearsal outcome

On December 5, 2026, a disposable Linux amd64 runner used Node 24.22.3 from
`sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5`
and authenticated Distribution 3.1.2 from
`sha256:52b489ad8e6f40d1a676702e3ce398ec796ce38f08fbb786e1f324baa12d84b8`.
The containers shared a loopback-only namespace. [Design and tradeoffs](classifarr-oci-protected-supervisor-design.md)

| Check | Observed |
| --- | --- |
| Permissions | The gateway ran under its own unprivileged Linux identity. It could read current publisher and authority custody through SQLite and could neither open those files for writing nor create sidecars. Its identity could not read the supervisor key or journal. The publisher received only the gateway credential and an anonymous direct registry request returned 401. |
| Live permits | The original gateway saw the version, attestation and index permits as the publisher committed them. Distribution accepted the single index PUT and the gateway stopped with its reply unresolved. |
| Interrupted proof handoff | The supervisor saved and verified the exact child's exit, then was killed before the proof reached authority. Two coordinators raced and one reserved generation 2. The successor opened on the original address with the target held. |
| Write hold | The predecessor credential returned 401. The successor read the exact index bytes and returned 503 for a repeat writer PUT. The same dispatch stayed held without a durable acknowledgement. Promotion stayed blocked. Distribution logged one attempted and accepted index PUT and zero alias PUTs. |

The rehearsal used synthetic requests and temporary credentials. The combined
case qualifies process loss after supervisor journal commit with its volume
intact. SQLite recovery from an interrupted writer transaction is a separate
failure point.

To run the dedicated case with both pinned images cached locally, use
`npm run test:local:protected-supervisor`.

All 26 integration cases passed with two test files running at a time. The
receipt conformance gate passed 156 Node and six Python checks. Two overlapping
test sweeps had exhausted short fixture deadlines on the shared Docker daemon.
The protected scenario now gives its long-lived actors a separate bounded
deadline.

## Next recommendation

Interrupt the custody writer inside an open rollback-journal transaction and
exercise the restricted gateway while recovery is pending. Verify that the
gateway denies forwarding, the writable owner recovers both custody copies, and
the original registry dispatch remains held until its own acknowledgement can
be proven.
