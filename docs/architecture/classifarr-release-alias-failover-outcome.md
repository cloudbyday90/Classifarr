# Classifarr release alias failover outcome

On December 2, 2026, two disposable PostgreSQL 18.6 containers used the
same pinned image as the shared-store rehearsal. The primary selected
`alias_sync` as its single synchronous standby. The tests used separate
administrator, replication, writer, and observer identities. Both database
ports were bound to loopback and the containers shared a dedicated Docker
network.
[Failover design and sources](classifarr-release-alias-failover-design.md)

- Writer enrollment, journal changes and settlement worked under the scoped
  grants. The writer could not alter claim identity, insert a result directly,
  delete rows, truncate the table, or create relations. The observer could
  read the store but could not mutate it or assume the writer role.
- Pausing WAL replay left the standby reachable. Its earlier journal bytes
  disagreed with the primary, and the store refused to confirm the read.
- After a reservation had been applied on the standby, a synthetic registry
  send left a held journal. A second reservation reached a real `SyncRep`
  wait while the standby was stopped. Canceling the wait emitted a PostgreSQL
  warning and left the reservation on the old primary. It caused zero sends.
- The old primary stopped with no restart policy before the standby was
  promoted. A fresh observer read byte-identical acknowledged state and the
  held journal. The canceled, primary-only reservation was absent. Pointing
  the protected writer at the promoted node without a verified standby
  refused enrollment and journal changes.

The test used synthetic registry responses and manually controlled the
database outage and promotion. It demonstrated recovery of acknowledged state
on the selected standby. It left the promoted service closed to publication.
Managed failover, endpoint fencing across hosts, and recovery of redundancy
need their own qualification. The test verified cleanup of its two
containers, data volumes, and network.
[Failover regression suite](../../scripts/__tests__/release-alias-postgres-failover.integration.mjs)

All three failover cases, five standalone store cases, and 75 release and
security workflow tests passed. The tooling suite passed 260 tests and
skipped one Linux-only case on Windows.

Draft PR #601 was the only open PR. Its receipt contract is already on
`main`. The remaining draft diff contains the original design document.
There were no open Dependabot PRs.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)

Next, inventory provider-side write and delete grants and verify which
identities must move behind the dedicated publisher. Use synthetic targets
to rehearse staging-to-public copy and retain digest and attestation checks.
Qualify authoritative database endpoint selection and restored synchronous
redundancy before enabling hosted publication or recovery.
