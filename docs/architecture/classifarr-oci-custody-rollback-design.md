# OCI custody rollback rehearsal design

Reviewed December 5, 2026. The [protected supervisor rehearsal](classifarr-oci-protected-supervisor-outcome.md)
qualified a read-only gateway and kept a registry write held across a signed
exit handoff. This slice checks the same gateway when a custody writer crashes
before committing a transaction across the publisher database and its witness.

## Recommendation

Reuse the pinned Linux runner, authenticated Distribution and separate gateway
and custody identities. Keep the accepted but unacknowledged index dispatch
held. Under the custody identity, add bounded scratch pages to both disposable
SQLite files. Start one write transaction, change both heads and dirty the
scratch pages with a small page cache to force SQLite to spill. A barrier requires
valid rollback journal headers and the uncommitted head in both on-disk database
files. Kill that exact process before it can commit. Other writable connections
remain idle until the recovery step. [SQLite cache spilling](https://www.sqlite.org/pragma.html#pragma_cache_spill) ·
[SQLite multi-file commit](https://www.sqlite.org/atomiccommit.html)

The gateway must return 503 to authenticated index and alias reads and to the
repeat index PUT during the recovery window. Count the upstream requests for
both references so the gateway cannot forward the GETs and still pass by
returning 503. Probe both original database files with SQLite read-only access
and require the recovery-specific result. Compare the files and journals before
and after those checks so a silent recovery cannot pass.
[SQLite hot journal recovery](https://sqlite.org/lockingv3.html) ·
[SQLite result codes](https://sqlite.org/rescode.html#readonly_rollback)

A fresh writable custody process opens the same database pair through the
existing witness check. Verify both original heads, all scratch pages, and the
removal of both rollback journals. The gateway must resume serving exact index
bytes and keep the same held dispatch and acknowledgement requirement. Count
one accepted index PUT and zero alias PUTs at Distribution. Preserve distinct
evidence for the remote write, process exit and local rollback.
[OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/) ·
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/)

## Tradeoffs

| Approach | Benefit | Cost |
| --- | --- | --- |
| Recover through the writable custody identity | The gateway stays least-privileged and the same witness check governs reopening. | A hot journal can temporarily block authenticated reads. |
| Give the gateway write access for recovery | Its next read could recover the database. | A process holding registry credentials could also alter custody evidence. |
| Replace the files or delete the journals | May clear an immediate availability symptom. | It can discard committed state or make the custody pair unreliable. |

The rehearsal uses fixture-only scratch pages and bounded process and request
deadlines. It covers a process kill after page spill and before `COMMIT`. Power
loss and interruption during SQLite's multi-file commit protocol are separate
failure points.
