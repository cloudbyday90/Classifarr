# Durable acknowledgements for compatibility index writes

## Scope and decision

In the local registry rehearsal, reserve the dispatch in the existing witnessed
SQLite queue before issuing its single compatibility index PUT. Bind the row to
the enrolled job, request hash, original owner, registry, tag, subject, proof,
index digest and queue lineage. A reserved dispatch cannot be reopened by a
second supervisor or by restarting the first one.

Commit the acknowledgement only after the supervisor receives a complete 201
with the expected manifest digest, closes admission to additional dispatches,
and observes its original worker close with the job held. The queue and its
witness advance together. Write the evidence in one transaction and keep
registry requests outside transactions. A restarted observer can recover using
the exact saved claim and the independent index–proof–index checks. Promotion
continues to depend on fresh discovery and its normal prerequisites.

There is one reservation per job, no retry budget and no time-based release.
The existing loopback adapter caps responses at 1 MiB and requests at four
seconds. Refusal, cancellation, a missing acknowledgement or a failed commit
leaves the existing hold in place. Fresh queues need no journal until dispatch;
older holds without evidence remain held. Store only the bounded claim and a
terminal state, with no raw response, manifest bytes or credentials.

## December 2026 research and tradeoffs

| Approach | Benefit | Cost or limitation |
| --- | --- | --- |
| Retry or infer success from the current tag | Fast when the desired bytes are already visible. | Cannot settle the original in-flight request. A repeated compatibility PUT can overwrite a later index update. [OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/) |
| Save the HTTP reply immediately and infer writer exit later | Preserves more acknowledgements. | Needs an independent durable source of worker identity and process termination. IPC disconnect establishes channel closure. [Node.js child process documentation](https://nodejs.org/download/release/latest-v24.x/docs/api/child_process.html) |
| Reserve before sending and commit only after reply and exit | Preserves exact dispatch attribution across process restart and denies repeat dispatch. | A crash before the terminal commit can retain a hold even when Distribution applied the index. [SQLite atomic commit](https://sqlite.org/atomiccommit.html) · [SQLite synchronous settings](https://www.sqlite.org/pragma.html) · [W3C PROV-DM](https://www.w3.org/TR/prov-dm/) |

Use witnessed SQLite in the existing rollback-journal mode, the pinned
loopback OCI transport, and a separate read-only verifier. The W3C provenance
model informs the separation of the dispatch, the supervisor's acknowledgement
and the later verification activity. This is developer tooling with no UI.

## Verification boundary

Stop an actual supervisor before and after its terminal commit, then open a new
process using the persisted files. Count requests using the disposable registry.
Verify that loss before commit cannot release the hold and that a committed
acknowledgement can produce one audited receipt with no repeat PUT. Exercise
duplicate reservation and a stale queue file paired with the current witness.
Process restart, a one-sided restore and the pinned fixture are the tested
boundaries. Coordinated file rollback, host power loss and hosted registry
writer fencing require separate evidence.
