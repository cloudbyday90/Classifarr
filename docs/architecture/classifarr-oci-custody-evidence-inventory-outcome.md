# OCI custody evidence inventory outcome

On December 5, 2026, the disposable Linux amd64 rehearsal used Node 24.22.3 from
`sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5`
and authenticated Distribution 3.1.2 from
`sha256:52b489ad8e6f40d1a676702e3ce398ec796ce38f08fbb786e1f324baa12d84b8`.
[Design and tradeoffs](classifarr-oci-custody-evidence-inventory-design.md)

| Observation | Publisher custody | Independent evidence |
| --- | --- | --- |
| Pending before admission | Both heads matched the previous head. No alias job existed. | The enrolled checkpoint held the exact pending intent. The completion journal was empty. |
| Committed after observer loss | Both heads advanced and the exact signed alias request was present as one queued job. The original index dispatch remained held and undrained. | The checkpoint and empty journal matched the pre-admission observation. |
| Both older copies restored | The verifier saw the same custody state it had read before admission, including the absence of the alias job. | The pending checkpoint and empty journal still matched. |
| Committed copies returned | The inventory matched the earlier post-commit reading. | Two fresh controllers refused recovery. The checkpoint stayed pending. |

The separate verifier could read the enrolled files but failed the filesystem
write-access check on each file and its directory. The coordinator owned and
restored both custody files, preserving their file identities. The checkpoint
and observer roles owned their respective stores, and Docker mounted custody,
checkpoint, and journal as three distinct volumes. These checks cover the
fixture's identities and restore operations. They establish no guarantees about
privileged host actors or independent infrastructure administration.

The live gateway returned 503 for authenticated index and alias reads and a
repeated index PUT during the hold. The independent Distribution log counted
one attempted and accepted index PUT, zero alias PUTs, three index GETs, and
two alias GETs. The post-receipt crash control also passed and resumed exact
index reads after one controller finalized. Run both cases with
`npm run test:local:protected-supervisor` and the pinned images.

All 27 integration tests and the 156 Node and six Python receipt conformance
checks passed. The runner removed its disposable containers and volumes.

## Next recommendation

Decide which store should own admission. An independently administered
admission authority could commit the exact request, previous head, resulting
head, and unique transition in the same transaction, then let the publisher
rebuild its local projection idempotently. Qualify that contract first against
a lost commit reply, a missing projection, and an older restore. If SQLite
continues to own admission, keep the pre-receipt crash gap held until an
independent record can prove the exact commit.
