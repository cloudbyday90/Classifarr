# Classifarr alias reconciliation design

Reconcile a held paired promotion only when the original writer has lost
dispatch authority for both aliases and all its accepted requests have
drained. Then verify a conclusive signed Hub receipt from that owner and
independently verify the candidate on both aliases. The decision consumes
trusted evidence through injected adapters and records a separate audit
entry on the exact still-active claim. This batch qualifies the decision
with disposable SQLite and synthetic registries. Official sources were
reviewed December 2, 2026.
[Admission outcome](classifarr-alias-admission-outcome.md) ·
[W3C PROV data model](https://www.w3.org/TR/prov-dm/)

| Option | Benefit | Cost |
| --- | --- | --- |
| Clear a claim after time or workflow cancellation | Recovers availability quickly. | A registry request already accepted by a remote server can still finish. |
| Settle exact verified completion after fencing and drain | Preserves the signed Hub evidence and admits a successor only after both end states verify. | Partial promotions, pre-start failures, and ambiguous requests remain held. |
| Complete or roll back a partial promotion | Could settle more failures. | Requires new write authority and a separately proven recovery protocol. |

Workflow cancellation signals the runner process tree. An OCI registry
receives manifest writes as remote requests. Classifarr requires positive
evidence about those requests before treating the former writer as drained.
The configured local reconciler must supply the authorized actor and a
verified drain record for the exact owner, operation, and target. Each
registry entry confirms dispatch closure and no outstanding requests, and
includes a durable evidence digest and timestamp. Production adapters for
those facts need separate qualification.
[GitHub cancellation sequence](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-cancellation) ·
[OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/) ·
[NIST security and privacy controls](https://csrc.nist.gov/pubs/sp/800/53/r5/upd1/final)

New opt-in publishers use the durable claim owner UUID as the signed Hub
attempt ID. Earlier receipts remain readable under v1. A receipt whose
owner does not match cannot settle a claim. Require all three signed phases
and an outcome of verified transition or verified unchanged. A measurement
gap may still carry a conclusive transition. The audit entry references the
original result hash and preserves the original measurements.
[Receipt wire contract](../operations/classifarr-release-receipt-v1.md)

After the drain, bound the decision to one read of the evidence, one finite
paired verification, and one conditional store update. Both alias digests
must match the signed release binding. Verify both provenance and platform
graphs, pull the expected digest on the verifier's native platform, and
recheck both aliases. Use the existing bounded registry helpers and fixed
targets. Any missing, partial, untrusted, or contradictory evidence keeps
the claim held. The decision issues zero registry mutation commands.

Store the reconciler, exact claim binding, drain evidence references,
observed digests, and timestamps separately from ordinary publisher
settlement. The conditional update atomically records the audit decision
and frees the target. A lost reply succeeds only on exact terminal
readback. Preserve the original operation ID after settlement. No timer,
hosted workflow, UI action, or production recovery credential is supplied.
Qualifying a real drain authority and a reconciled hosted starting point
are prerequisites to wiring the service into release operation.
