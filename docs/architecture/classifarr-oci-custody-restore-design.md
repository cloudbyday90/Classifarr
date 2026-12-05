# OCI one-sided custody restore rehearsal design

Reviewed December 5, 2026. The [custody commit rehearsal](classifarr-oci-custody-commit-outcome.md)
qualified an exact alias admission after the writer's reply was lost. This
slice checks that a running gateway rejects either stale publisher custody
file after that admission commits.

## Recommendation

Reuse the protected Linux runner, read-only gateway and authenticated
Distribution. While writers are idle, capture each SQLite member just before
alias admission and again after the exact admission is verified. Save each
generation in the disposable fixture's private directory and verify both
snapshots' logical heads. Use SQLite's backup API for capture and restore.
Restore into the enrolled path through SQLite so normal locking and cache
invalidation apply. [SQLite Backup API](https://sqlite.org/backup.html) ·
[Node.js SQLite](https://nodejs.org/download/release/latest-v24.x/docs/api/sqlite.html)

Restore the stale primary first, then the stale witness in a separate step.
Verify that the enrolled file identities and permissions are intact and use
fresh standalone SQLite reads to confirm the selected member's old head and
the other member's current head. In each mismatch window, the same running
gateway must return 503 to authenticated index and alias GETs and to a repeat
index PUT. Restore the current member before starting the other step and
require exact-byte readback over the same gateway. [SQLite attached databases](https://www.sqlite.org/lang_attach.html) ·
[SQLite file and recovery safety](https://www.sqlite.org/howtocorrupt.html)

Check the independent Distribution logs for zero forwards during both mismatch
windows, one original accepted index PUT and zero alias PUTs. Reopen the
current custody pair and verify the queued signed admission, the original
dispatch binding and its missing acknowledgement. The backup generation and
registry dispatch each retain their own provenance.
[OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/) ·
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/)

## Tradeoffs

| Approach | Benefit | Cost |
| --- | --- | --- |
| Restore one member through SQLite on the same file | Checks whether live admissions detect stale content through the existing witness gate. | Requires confirmed snapshots and an idle test writer during each restore. |
| Switch the database path to an older file | Exercises file identity checks. | A changed inode could account for the denial without exercising the witness comparison. |
| Read only a freshly opened database to check the restore | Verifies the selected copies' heads. | Misses stale pages or connections in the already-running gateway. |

The rehearsal uses the existing process and request deadlines and a bounded
set of snapshots. It covers one mismatched member at a time in disposable
custody. A coordinated rollback of both members requires separate evidence.
