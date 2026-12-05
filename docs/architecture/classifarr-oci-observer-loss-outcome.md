# OCI exit observer loss rehearsal outcome

On December 4, 2026, Node 24.22.3 processes exercised the existing exit-proof
recovery against disposable SQLite custody and a loopback Distribution 3.1.2
registry pinned to
`sha256:52b489ad8e6f40d1a676702e3ce398ec796ce38f08fbb786e1f324baa12d84b8`.
[Design and supervisor tradeoffs](classifarr-oci-observer-loss-design.md)

| Check | Observed |
| --- | --- |
| Exact child exited | After the issuing coordinator died, the observer closed its exact gateway, received a clean `close` result and signed the observation in memory. The original address refused connections. |
| Observer died before recording | The fixture killed the observer before it called the SQLite writer. The signature remained null. Generation, owner, grant hash and the primary and witness heads retained their pre-crash values. |
| Restart | Both fresh coordinators reported generation 1 outstanding and returned no listener or credentials. The original listener still refused connections. |
| Registry evidence | Distribution returned the exact index bytes. The same dispatch stayed held with no durable acknowledgement. Distribution counted one index PUT and zero alias PUTs. |

The crash point was before SQLite submission. The test used a shared local
fixture account. Recovery from this interruption would need independently
retained evidence from the enrolled observer.

All 24 loopback cases and the receipt conformance gate passed. The receipt gate
ran 156 Node and six Python checks.

## Next recommendation

Qualify a supervisor under a separate service identity on a disposable host.
Have it record and verify a signed exact-child exit in its own durable journal
before handing it to the authority. Test recovery when the handoff is interrupted
after the journal commit, and continued holds when the journal is incomplete or
contains evidence for another grant.
