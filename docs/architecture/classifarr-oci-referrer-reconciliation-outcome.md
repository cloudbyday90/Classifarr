# Held OCI referrers index rehearsal outcome

On December 4, 2026, the local rehearsal recovered a held compatibility index
using the pinned Distribution 3.1.2 image and a disposable, witnessed SQLite
queue. The test writer was a separate Node 24.22.3 process that received no
registry endpoint or credentials. The supervisor owned its one permitted PUT.
[Design and tradeoffs](classifarr-oci-referrer-reconciliation-design.md)

| Check | Observed result |
| --- | --- |
| Worker acknowledgement lost | Distribution returned its complete success reply to the supervisor. The worker entered `held` and exited. The index and proof were visible. Promotion remained blocked in a fresh process. |
| Supervisor acknowledgement unavailable | The fixture interrupted the reply between the loopback transport and the supervisor after Distribution applied the bytes. The worker stopped, the index was visible, and the original hold still blocked promotion after restart. |
| Exact evidence | A copied drain, a second supervision registration, a different repository, a missing proof and a tag change during verification all failed. A hold before dispatch had no write permit to reconcile. |
| Atomic recovery | A forced receipt-update failure rolled back the audit insert and left both witness heads unchanged. Two connections observed the same claim. The first committed and lost its synthetic acknowledgement. Both returned the same saved result and only one audit was stored. |
| Promotion | A reopened store replayed the audited result. Later index drift blocked promotion until the proof was rediscoverable. The publisher issued one index PUT in total, and the alias changed only on a later explicit promotion. The test itself deliberately changed the index to exercise drift. |
| Native discovery | Zot 2.1.23 still qualified exact discovery before promotion through the native API. |

The independent reader fetched and qualified the manifest by digest. The
synthetic signature and staged dependency graph were verified through the
existing staged artifact checks. The two index observations bracketed the
proof read. The fixture supplied exclusive publisher access and separately
injected index drift. These checks cover windows observed in the rehearsal.

The receipt conformance gate passed 156 Node and six Python checks. The three
referrer cases, one single-target registry case and nine staged-copy cases
passed against disposable loopback registries.

## Recommended next step

Qualify delivery of the supervisor's exact acknowledgement across a supervisor
restart with a durable transport journal. Test crashes before and after the
journal commit and require unresolved dispatches to stay held. The current
drain proof depends on the surviving supervisor. It establishes no per-writer
drain guarantee for hosted registries.
