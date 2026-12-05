# Gateway replacement with verified writer admission

## Scope

Rehearse replacement of the loopback gateway on the same address using distinct
Node processes. The fixture coordinator owns the current gateway generation,
registry enrollment, route configuration and original SQLite custody. It waits
for the predecessor to exit before starting a replacement. The replacement gets
its configuration and the coordinator's current grant over private IPC. Writer
and recovery credentials remain ephemeral and separate.

Before admitting writes, verify the generation, exact target and route binding.
Open the supplied existing queue and witness with the enrolled configuration.
Require the original queue and witness file identities. Compare their verified
lineage and head with the checkpoint read by the coordinator after predecessor
exit. Even byte-identical copies would diverge from the original custody once
jobs advance. A stale grant, unavailable or mismatched custody, pause, or existing
active job leaves writer admission closed.
Use the active slot for the enrolled registry, regardless of whether the job
was checking, writing or held.

With verified custody, a recovery identity may read while an earlier job is
held. The witnessed acknowledgement and independent OCI readback can reconcile
that job. Verify a fresh checkpoint and grant before launching an open writer.
Before forwarding a PUT, check the live custody witness and require the current
`write_started` permit to bind the exact job, owner and manifest reference. A
compatibility index also needs its durable dispatch reservation. Consume each
permit once within the gateway's lifetime at the forwarding boundary. Pause
blocks writes and an idle registry supplies no permit. The coordinator grants
one gateway lifetime at a time. The freshness check depends on the coordinator
reading the original current custody. Restoring both authoritative files
together or rewinding a matching pair during an active lifetime remains outside
this rehearsal.

Keep the existing limits on request size, deadlines and methods. The gateway
allows only pinned OCI references. There is no retry or timed hold release.
Failed checks leave the journal and registry alone. The fixture uses no
production credentials, endpoints, workflows or application UI.

## December 2026 research and tradeoffs

| Approach | Benefit | Cost or limitation |
| --- | --- | --- |
| Trust the replacement's saved configuration | Simple startup and low coordination cost. | A restored configuration can authorize a retired writer. Fresh authorization needs a current source independent of the replacement. [NIST Zero Trust Architecture](https://csrc.nist.gov/pubs/sp/800/207/final) · [RFC 7662](https://www.rfc-editor.org/rfc/rfc7662.html) |
| Compare the queue and witness only | Detects a one-sided restore using the existing SQLite custody. | A matching old pair requires an independent current checkpoint. [SQLite atomic commit](https://www.sqlite.org/atomiccommit.html) |
| Verify current grant and custody after the predecessor exits | Blocks stale launches and isolates the original dispatch from new writer admission. | Replacing a gateway requires coordination and a short interruption. An unresolved dispatch can keep the target closed. [OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/) |

Use a trusted local coordinator, a verified per-target journal snapshot, and
separate read-only recovery. Keep outcome reports to fixed status codes and
counts. W3C data minimization supports keeping credentials, manifests and
internal grant material out of persisted evidence. [W3C Privacy Principles](https://www.w3.org/TR/privacy-principles/)
