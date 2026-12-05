# OCI predecessor exit evidence outcome

On December 4, 2026, a Node 24.22.3 observer launched the gateway independently
of the coordinator that reserved its generation. The rehearsal used separately
witnessed SQLite custody and disposable Distribution 3.1.2 pinned to
`sha256:52b489ad8e6f40d1a676702e3ce398ec796ce38f08fbb786e1f324baa12d84b8`.
[Design and tradeoffs](classifarr-oci-predecessor-exit-design.md)

| Check | Observed |
| --- | --- |
| Issuer exits while gateway is alive | A fresh coordinator found generation 1 outstanding and returned no listener. The observer's gateway still answered a registry read. |
| Observation and readback | A forged signature failed at admission. Changing the saved signature caused a fresh coordinator to reject the authority without clearing its owner. |
| Recovery and replay | After both the issuer and the observer had exited, two fresh coordinators raced. One acquired generation 2 at the original address. The archived generation 1 signature could not retire it. The old writer credential was denied and the new writer made one verified version PUT. |
| Interrupted OCI dispatch | Distribution accepted the index before the original coordinator died. After recording the gateway's exit, generation 2 could read the exact index bytes and refused further PUTs. The dispatch remained held with no durable acknowledgement. Distribution recorded one index PUT and zero alias writes. |

The signed exit required an observer enrolled before launch and evidence from
its exact child. A separate journal supplies registry acknowledgement. The
qualification used sibling processes under a trusted local fixture account.

All 23 loopback integration cases passed, along with 156 Node and six Python
receipt conformance checks.

## Next recommendation

Rehearse observer loss before its exit record commits, including a restart after
the gateway becomes unreachable. Confirm that the claim remains held, then assess
whether a separately administered supervisor can retain trustworthy evidence
without granting a restarted coordinator authority to infer the exit.
