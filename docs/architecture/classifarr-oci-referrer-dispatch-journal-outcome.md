# Compatibility index acknowledgement restart rehearsal

On December 4, 2026, Node 24.22.3 processes exercised the journal against
disposable Distribution 3.1.2. The independent reader used the same verified
staged artifact and exact index, proof and index readback as the original
rehearsal. [Design and tradeoffs](classifarr-oci-referrer-dispatch-journal-design.md)

| Interrupted process state | Observed after restart |
| --- | --- |
| Supervisor received the exact HTTP reply and observed the worker close, then died before the acknowledgement commit | The desired index was already visible. A new process found the existing hold and no committed acknowledgement. Promotion remained blocked. |
| Supervisor died after the acknowledgement commit | A fresh process verified the exact index and proof and saved the reconciled receipt. A second fresh process returned the same outcome. Only a later explicit promotion changed the alias. |
| Supervisor died after the registry replied and before the worker received its reply | The Windows run could leave `write_started` because the original worker never saved a hold. Either active state occupies the same registry slot and blocks promotion. |
| Second reservation, legacy hold and missing transport acknowledgement | A competing connection could not reserve the same dispatch. A legacy hold and a transport result lost before verification could not authorize reconciliation. |
| Queue copied immediately before the acknowledgement commit | The copy matched the unchanged witness in the pre-commit crash. It was refused against the post-commit witness. |

The disposable registry logged one completed compatibility PUT per crash
scenario. Recovery sent no additional PUTs. The test terminated actual
supervisor processes, with no production registry or external writer involved.
This tested restart and a one-sided stale restore. A coordinated rollback of
both files and an interrupted host or storage device require separate tests.

The receipt gate passed 156 Node and six Python checks. All 15 loopback
integration cases passed across the journal, referrer, single-target registry
and staged-copy suites.

## Next recommendation

Rehearse an exclusive registry writer and a separate read-only recovery
identity with disposable credentials. Confirm that a replaced supervisor
cannot write after its credentials are revoked. Keep an unresolved dispatch
blocked until there is evidence about its actual outcome.
