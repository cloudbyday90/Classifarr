# OCI custody rollback rehearsal outcome

On December 5, 2026, a disposable Linux amd64 runner used Node 24.22.3 from
`sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5`
and authenticated Distribution 3.1.2 from
`sha256:52b489ad8e6f40d1a676702e3ce398ec796ce38f08fbb786e1f324baa12d84b8`.
[Design and tradeoffs](classifarr-oci-custody-rollback-design.md)

| Check | Observed |
| --- | --- |
| Real spill before process loss | The writer changed both heads and dirtied 48 existing scratch rows in each SQLite file. Both raw databases contained the uncommitted head and both journals had valid headers. The fixture killed that exact writer before commit. |
| Recovery window | Both read-only SQLite probes returned `SQLITE_READONLY_ROLLBACK`. The gateway returned 503 for index and alias GETs and for a repeat index PUT. The two databases and journals retained the same byte digests across the probes. |
| Writable recovery | A fresh writable custody process used the existing witness check to restore both original heads and all scratch rows. Both rollback journals disappeared. The same gateway again returned the exact index bytes and the expected missing-alias response. |
| Registry dispatch | Distribution logged the initial compatibility lookup and the two healthy index GETs. It logged the two healthy alias GETs and no extra GET during the recovery window. The original dispatch kept its identity, held state and absent acknowledgement. Distribution logged one attempted and accepted index PUT and zero alias PUTs. |

The rehearsal covers process loss after dirty pages reached disk and before
`COMMIT`. It uses an isolated fixture volume and temporary registry credentials.
Run it through `npm run test:local:protected-supervisor` with the pinned images
cached locally.

All 26 integration cases passed with two test files running at a time. The
receipt conformance gate passed 156 Node and six Python checks.

## Next recommendation

Rehearse the other side of the commit boundary. Terminate the writable custody
process after both files commit and before it reports success. Verify that a
fresh process can recognize the exact committed transition without repeating it
or changing the separate registry acknowledgement requirement.
