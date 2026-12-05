# OCI coordinator restart rehearsal outcome

On December 4, 2026, independent Node 24.22.3 coordinator processes used a
separately witnessed SQLite authority and a disposable Distribution 3.1.2
registry. The fixture used private launch IPC and original authority file
identities. [Design and tradeoffs](classifarr-oci-coordinator-restart-design.md)

The registry manifest was pinned to
`sha256:52b489ad8e6f40d1a676702e3ce398ec796ce38f08fbb786e1f324baa12d84b8`.

| Check | Observed |
| --- | --- |
| Overlapping acquisition | Two coordinators opened the same empty authority. One reserved generation 1 and launched a gateway. The other reported the outstanding owner and supplied no listener. |
| Clean exit and old grant | The issuing coordinator observed its gateway's exit and committed retirement. Subsequent coordinators advanced the generation. A complete older configuration and grant were denied at the same address. A durable launch missing its authority context was denied. |
| Authority rollback | Restoring the older authority primary at its original path while preserving the current witness prevented the coordinator from launching a gateway. |
| Authority loss before forwarding | An otherwise valid request reached the pre-forward barrier. A witness mismatch then caused the gateway to refuse it, with zero version PUTs at Distribution. After restoring the witness, the same live permit produced one exact write and verified readback. |
| Interrupted coordinator | Distribution accepted the index before the coordinator died. The restarted coordinator kept generation 1 outstanding, and a fresh connection could not retire it with the old grant. The publisher retained its unresolved dispatch. Distribution recorded one index PUT and zero alias writes. |

The rehearsal fences successor launch through the trusted coordinator. It
exercises one-sided rollback of the ultimate authority and whole-grant replay.
Independent enforcement against a cloned listener and coordinated rollback of
both ultimate authority files require separate evidence.

The receipt gate passed 156 Node and six Python checks. All 21 loopback
integration cases passed across coordinator restart, gateway replacement,
credential rotation, the dispatch journal, referrers, the single-target
registry and staged copy. Disposable containers and volumes were removed.

## Next recommendation

Rehearse an independent, durable observation of predecessor retirement. Require
that evidence to identify the exact gateway before clearing an outstanding owner,
and keep the separate OCI acknowledgement requirement for unresolved writes.
