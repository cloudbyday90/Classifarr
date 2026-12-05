# OCI protected supervisor rehearsal design

Reviewed December 5, 2026. The [supervisor journal rehearsal](classifarr-oci-supervisor-exit-journal-outcome.md)
qualified interrupted proof handoff with a synthetic listener. This slice uses
the credential-bearing gateway and an authenticated Distribution instance to
exercise the same handoff while a real registry write remains unacknowledged.

## Recommendation

Pin the Node and Distribution images. Distribution owns a network namespace
with only loopback. The rehearsal runner shares that namespace without
publishing a port. Keep source read-only, use a disposable volume and bound
processes, memory, HTTP exchanges and child lifetimes. The trusted bootstrap
uses a fresh test credential to seed Distribution and passes it to the gateway
through private fixture IPC. The long-lived publisher receives only the
gateway credential. [Docker container networking](https://docs.docker.com/reference/cli/docker/container/run/) ·
[Distribution configuration](https://distribution.github.io/distribution/about/configuration/)

Use separate Linux identities for the gateway, supervisor and coordinator.
The gateway reads the original publisher and authority database pairs. Use
SQLite read-only opening, an explicit read-only URI for the attached witness,
and deferred read transactions. Verify both files on every admission check so
the gateway sees new permits and holds. The gateway's filesystem permissions
also deny writes and creation of sidecar files. The writer identity owns
both pairs and handles any rollback recovery. The supervisor retains its
private signing key and journal. [Node.js SQLite](https://nodejs.org/download/release/latest-v24.x/docs/api/sqlite.html) ·
[SQLite URI filenames](https://www.sqlite.org/uri.html) ·
[SQLite rollback locking](https://sqlite.org/lockingv3.html)

Hold the response after Distribution accepts the index PUT. The supervisor
stops the exact gateway, commits the signed exit to its journal and dies before
handoff. A fresh coordinator imports proof and races to reserve the successor.
The successor can read the exact index but must reject a repeated PUT. Preserve
the original held dispatch and require its own durable acknowledgement. Count
one attempted and accepted index PUT and zero alias PUTs at Distribution.
[OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/) ·
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/)

## Tradeoffs

| Option | Benefit | Cost |
| --- | --- | --- |
| Read original SQLite custody with a restricted gateway identity | Each request checks the live grant and permit. The filesystem and SQLite each enforce read-only access. | A hot rollback journal can require the writer to reopen and recover custody before reads resume. |
| Give the gateway a writable custody handle | The same process can recover a journal. | The credential-bearing process gains authority over the evidence that gates its writes. |
| Copy custody into a read-only snapshot | Convenient process permissions. | A snapshot cannot show a revoked grant or a newly reserved permit. |

Qualify the restricted live-read path in the disposable rehearsal. A failed
admission check must block forwarding. The journal shows that a child exited,
while Distribution and the dispatch journal supply distinct evidence about the
write. The rehearsal assumes a trusted Docker host and fixture bootstrap.
