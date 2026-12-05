# OCI admission PUT race design

The [authority-backed gateway](classifarr-oci-admission-gateway-outcome.md)
held forwarding when authority or projection checks failed. Its original
index write already occupied the registry slot. Add an independent disposable
case where the gateway starts ready and the requested alias has a genuine
write permit.

Publish the version, attestation and compatibility index through the protected
fixture. Reconcile the index through the existing read-only recovery path
using its durable drain and exact registry readback. Retire that gateway using
the observed-exit flow.
Enroll the exact signed `latest` request against the resulting publisher
head in PostgreSQL. Build the projection from its committed event. The new
gateway keeps the existing authority grant and live publisher permit checks.
Its PostgreSQL enrollment pins the allowed write job. The live publisher
head can advance as it claims that job and records the write permit.

Use a single test barrier on the scoped broker. Pause after the committed
event has been verified in PostgreSQL and before returning its transition ID.
The harness sends only the one eligible PUT during the pause. Change the
projection under its existing owner, release the broker reply and expect
503. The gateway reads the projection after awaiting that reply. Verify the
exact permit remains available and the conflicting projection stays stored.
Restore the older projection and rebuild it explicitly. Retry the same bytes
through the same live permit, require 201 and exact readback, and refuse a
duplicate without using a second permit.

Count exact alias PUT attempts from Distribution. One attempted and accepted
PUT for the verified retry means the conflicting request and duplicate made
zero upstream attempts. Check the original held-dispatch branch independently.
Bound the one-shot barrier with the existing request and process deadlines.
This case qualifies a projection change before comparison. The request still
crosses independently administered stores and a remote forwarding boundary.

## Options and recommendation

| Approach | Benefit | Cost |
| --- | --- | --- |
| Check a blocked write | Reuses the held target | The request can fail before reaching the broker |
| Use a mocked successful authority lookup | Isolates callback ordering | Leaves PostgreSQL and the actual socket path untested |
| Pause an eligible PUT at the real broker | Exercises a fresh query, exact projection and genuine write permit together | Adds another isolated registry and a positive control write |

Use the third approach. PostgreSQL documents the committed snapshot available
to a Read Committed query. W3C PROV's derivation model supports binding the
projection to its authority event. OCI Distribution defines the manifest PUT
and its success response. RFC 9110 documents idempotent HTTP semantics. The
rehearsal retries only a request with a demonstrated pre-dispatch refusal and
an intact permit. Sources verified December 5, 2026.
[PostgreSQL Read Committed](https://www.postgresql.org/docs/18/transaction-iso.html)
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/)
[OCI Distribution](https://specs.opencontainers.org/distribution-spec/?v=v1.1.1)
[RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html)
