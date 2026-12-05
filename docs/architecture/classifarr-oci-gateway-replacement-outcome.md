# OCI gateway replacement rehearsal outcome

On December 4, 2026, distinct Node 24.22.3 gateway processes used the same
loopback address with a disposable, authenticated Distribution 3.1.2 backend.
The fixture coordinator observed predecessor exit and read the original queue
and witness before authorizing the successor. [Design and tradeoffs](classifarr-oci-gateway-replacement-design.md)

| Check | Observed |
| --- | --- |
| Stale authorization | A replacement launched with the old gateway configuration refused authenticated GET and valid PUT probes. The still-running retired writer's credential failed at the same address after a successful replacement. |
| Journal custody | The gateway refused a stale queue paired with the current witness, a matching older pair, and byte-identical current copies. A live witness mismatch on the original file also blocked reads. |
| Exact dispatch | The gateway consumed the current job and owner permit at dispatch. A duplicate request while the original PUT awaited its acknowledgement was refused. A ready gateway also refused a request without an active permit. |
| Acknowledged predecessor | Only read-only recovery was available while the job was held. The verified acknowledgement and OCI readback reconciled the original job. A separate launch with a fresh grant allowed one explicit alias promotion. |
| Replacement during an unresolved reply | Distribution accepted one index PUT. The predecessor gateway retired before returning its reply, and the replacement kept writes blocked. The index remained visible but recovery found no durable acknowledgement. Distribution received no repeat PUT or alias write. |

The coordinator and its authority remained live throughout the loopback
rehearsal. The current custody checkpoint was independent of each replacement
process. This covers gateway process replacement and rejects detached custody
copies. Coordinator loss and hosted registry credentials require separate
evidence.

The receipt gate passed 156 Node and six Python checks. All 19 loopback
integration cases passed, including the replacement, credential rotation,
journal, referrer, single-target registry and staged-copy suites. Disposable
containers and their anonymous volumes were removed.

## Next recommendation

Rehearse coordinator restart with a durable authority generation independent of
the gateway and queue snapshots. Verify startup denial for old grants, stale
authority and unknown predecessor ownership before admitting another writer.
