# Reconciliation of a held OCI referrers index

## Scope

Recover one locally held compatibility index after the writer loses its reply.
The synthetic worker can issue its one approved write only through a loopback
transport supervised by its parent. The parent binds the dispatch to the exact
durable claim, closes admission, waits for the original process to close and
requires a fully received upstream success for that dispatch. A timeout, an
unknown response or the absence of a dispatch leaves the claim held.

A separate reader verifies the enrolled fallback index, fetches the proof
manifest by digest, checks its exact subject, and reads the index again. The
reader uses the independently verified staged artifact for descriptor checks.
SQLite rechecks the original claim and commits the audit, receipt and witness
together. Repeating the same decision returns the stored receipt. Promotion
still requires fresh discovery and remains subject to the existing scope and
prerequisite checks.

## December 2026 research and tradeoffs

| Approach | Benefit | Cost or limitation |
| --- | --- | --- |
| Repeat the manifest PUT | Simple after a lost HTTP response. | A compatibility tag is shared state. Repeating stale index bytes can discard descriptors added since the first attempt. [HTTP Semantics §9.2.2](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2) · [OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/) |
| Read the desired digest once | Identifies the bytes visible at that instant. | A read cannot account for the original pending request. Node's child `close` confirms process and stream closure. The supervised upstream acknowledgement supplies separate transport evidence. [Node.js 24 child processes](https://nodejs.org/download/release/latest-v24.x/docs/api/child_process.html) |
| Supervise dispatch, read independently and commit locally | Preserves prior evidence, avoids a second PUT and attributes the recovery to the same claim. | Adds a fenced supervisor and a second index read. The observation still depends on exclusive fixture write authority. [W3C PROV-DM](https://www.w3.org/TR/prov-dm/) · [SQLite atomic commit](https://sqlite.org/atomiccommit.html) |

Use one supervised dispatch, Node's process close observation, OCI digest and
descriptor checks, and the existing SQLite rollback-journal custody and witness.
The audit contains bounded claim and digest evidence. It omits wire bodies,
signatures and credentials. This is developer tooling with no UI. W3C PROV-DM
informs attribution of the original dispatch and subsequent verification.
