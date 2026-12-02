# Classifarr registry dispatch journal design

Official sources were reviewed December 2, 2026. Docker Hub documents
credential controls, repository-scoped bearer tokens, activity logs, and
individual blob-upload status. GitHub documents Container Registry access,
job-token expiry, workflow cancellation, and published package versions.
The reviewed APIs provide no documented writer-wide proof that all accepted
manifest writes have finished. An OCI alias read establishes current content.
An exact manifest PUT reply establishes that request's successful write.
Those facts have different provenance and neither proves an old writer has
drained both registries.
[Docker Registry API](https://docs.docker.com/reference/api/registry/latest/) ·
[Docker Registry authentication](https://docs.docker.com/reference/api/registry/auth/) ·
[Docker activity logs](https://docs.docker.com/accounts/organization/activity-logs/) ·
[GitHub Packages API](https://docs.github.com/en/rest/packages/packages) ·
[GitHub job token](https://docs.github.com/en/actions/concepts/security/github_token) ·
[GitHub cancellation](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-cancellation) ·
[OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/)

| Option | Benefit | Cost |
| --- | --- | --- |
| Reconcile from token expiry and alias reads | Uses current provider controls. | An accepted remote manifest write can remain unresolved. |
| Qualify an exclusive gateway's local dispatch journal | Can account for admission, exact acknowledgement, and missing replies. | Requires a shared authority and exclusive credentials before hosted use. Unknown writes can still hold indefinitely. |
| Seek provider-specific drain evidence | Could resolve requests that lost their response. | Requires independent qualification for both providers and their exact writer scope. |

Model one final manifest dispatch per writer and registry. Atomically
enroll the empty journal with the original admission claim before making
dispatch available. The service consumes an enrolled row and exposes no
enrollment or replacement operation. Serialize the durable reservation and
fence through exact compare-and-set. Require a definite reservation and
exact readback before one transport call. Bind that call to the claim,
registry, tag, requested digest, and a fresh dispatch ID. Use a bounded
transport whose adapter owns credential custody, timeouts, and reply parsing.
The local qualification uses loopback HTTP only.
[SQLite atomic commit](https://www.sqlite.org/atomiccommit.html) ·
[W3C PROV data model](https://www.w3.org/TR/prov-dm/)

Fencing closes new reservations. A reservation already admitted at the
fence remains accounted for until its exact `201` and digest reply is
durably recorded. A process can stop before sending or after the registry
accepts a request. A lost, malformed, or ambiguous reply leaves the slot
unresolved. The journal never retries the transport or infers completion
from current alias state. A fence or an acknowledgement can retry its local
compare-and-set after a concurrent write advances the record. A lost local
acknowledgement may settle only through exact terminal slot readback.

Emit drain evidence only for the exact enrolled writer with a durable
fence and every reserved slot acknowledged. Unused slots are evidence of
no admitted write within the exclusive gateway's scope. The evidence
includes hashes of the exact stored snapshot scoped to each registry and the
observation time. Existing reconciliation still checks the original signed
result and both aliases. Both normal settlement and reconciliation must check
that an enrolled journal is fenced and drained in the same transaction that
releases its target. This prevents a successor from acquiring it while a
previous reservation can still send or finish.

A historic direct writer or a restored incomplete journal needs separate
qualification. The local journal supplies no acquisition, network listener,
credentials, production gateway, or workflow activation.
