# OCI custody completion recovery design

The [freshness rehearsal](classifarr-oci-custody-freshness-outcome.md) left a
pending checkpoint closed when the controller lost its verified post-commit
head. This slice covers one serialized alias admission in the existing
disposable Distribution rehearsal. Admission queues the exact alias request.
The original uncertain index write still holds the target.

Give a distinct Linux observer account a synthetic Ed25519 key and one
receipt slot on a separate volume. Pin the public key, checkpoint file
identity and scope, publisher custody files, and signed requests in root-owned
fixture launch data. The observer reads the pending checkpoint and verifies
that the alias job is absent before the fixture lets the writer proceed. After
commit, it rechecks the checkpoint, both custody heads, the exact queued job,
and the original held dispatch. It signs a versioned statement binding that
evidence to the checkpoint identity, sequence, previous head and intent.
SQLite commits the receipt in DELETE mode with EXTRA synchronization. The
observer reopens it and verifies the exact signature before acknowledging it.

The checkpoint controller reconstructs the expected statement from the sealed
enrollment, pending checkpoint and current custody reads. It accepts only a
match with the observer's saved signature. Test killing the actual controller
after verification and before it advances the checkpoint. Start two fresh
controllers with just the launch file. A compare-and-set allows one to advance
the checkpoint. Repeated attempts against a completed checkpoint do no work.
The controller role can read evidence and advance the checkpoint. The observer
can save evidence and cannot advance the checkpoint. Both roles have read-only
custody access.

Missing, malformed, wrong-operation or stale evidence leaves the checkpoint
pending. A loss before receipt storage needs separate reconciliation. A matching
head alone cannot establish which operation produced it. The rehearsal bounds
evidence to one row and uses the existing process deadlines, gateway admission
checks, and total registry request assertions. It tests process loss with the
observer storage intact. Host power loss and coordinated rollback of all stores
require separate qualification.

## Options and recommendation

| Option | Benefit | Cost |
| --- | --- | --- |
| Keep the verified head in memory | Keeps the checkpoint and controller simple | The controller's exit loses the ability to complete automatically |
| Recover from the two current custody files | Avoids a third evidence store | A restored or unrelated pair can agree without proving this admission |
| Retain a signed completion statement | Binds recovery to the prior checkpoint and independently observed commit | Requires a separate observer identity and storage, and can still leave a pending state before proof storage |

Use the separate observer, one exact signed statement and the existing
checkpoint compare-and-set. W3C PROV's distinction between generation and usage
informs the separate admission, evidence generation, and finalization steps.
The receipt uses RFC 8032 Ed25519 and SQLite's documented rollback-journal
synchronization. Sources verified December 5, 2026.
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/)
[RFC 8032](https://www.rfc-editor.org/rfc/rfc8032.html)
[SQLite synchronization](https://www2.sqlite.org/pragma.html#pragma_synchronous)
