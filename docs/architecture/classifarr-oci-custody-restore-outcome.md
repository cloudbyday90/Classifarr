# OCI one-sided custody restore rehearsal outcome

On December 5, 2026, a disposable Linux amd64 runner used Node 24.22.3 from
`sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5`
and authenticated Distribution 3.1.2 from
`sha256:52b489ad8e6f40d1a676702e3ce398ec796ce38f08fbb786e1f324baa12d84b8`.
[Design and tradeoffs](classifarr-oci-custody-restore-design.md)

| Check | Observed |
| --- | --- |
| Snapshot identity | Both generations matched the expected logical heads. SQLite restored each selected member into its enrolled inode with the original permissions. The other member's bytes stayed identical. |
| Stale primary | A fresh SQLite read found the old primary head and current witness head. The running gateway returned 503 for index and alias GETs and for a repeat index PUT. Restoring the current primary brought back exact index readback and the expected missing-alias response. |
| Stale witness | The same gateway and credentials returned the same refusals with the current primary and old witness. Readback resumed after restoring the current witness. |
| Registry and custody evidence | Distribution logged the six expected index GETs and four expected alias GETs outside both mismatch windows. It counted one attempted and accepted index PUT and zero alias PUTs. A fresh read verified the committed alias request and the same held index dispatch without a drain acknowledgement. |

The rehearsal qualifies one stale member at a time. It uses a disposable
fixture volume, and SQLite applies each swap while the other writers are idle.
Run it through `npm run test:local:protected-supervisor` with the pinned images
cached locally.

All 26 integration cases passed with two test files running at a time. The
receipt conformance gate passed 156 Node and six Python checks.

## Next recommendation

Qualify a trusted freshness checkpoint outside the SQLite pair. Restore both
members to the same earlier committed generation and verify that the
independent checkpoint can stop the gateway before forwarding. Exercise both
lost checkpoint updates and partial custody restores in the disposable runner.
