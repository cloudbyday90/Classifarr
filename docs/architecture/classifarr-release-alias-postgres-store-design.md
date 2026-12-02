# Classifarr release alias PostgreSQL store design

The December 2, 2026 source review favors PostgreSQL for the next qualification.
A unique partial index can exclude a competing active claim for the same target.
At Read Committed, PostgreSQL rechecks an UPDATE's predicate after a concurrent
writer changes the row. This supports exact compare-and-set without holding a
database transaction open across a registry request.
[Partial indexes](https://www.postgresql.org/docs/18/sql-createindex.html) ·
[PostgreSQL transaction isolation](https://www.postgresql.org/docs/18/transaction-iso.html)

| Option | Benefit | Cost |
| --- | --- | --- |
| Local SQLite | Small, already qualified for a single local store. | A local database file is a poor boundary for separate hosted workers. |
| Shared PostgreSQL | Atomic enrollment, exact state comparison, and durable visibility across connections. | Requires independent storage, bounded connections, and an explicit failover policy. |
| Lease or workflow concurrency alone | Fewer storage components. | A lease can expire while a remote registry write remains unresolved. |

Use a dedicated schema outside the application database migrations. Store
the claim and its initial journal in one row. An operation can enroll once
for its lifetime, and one unsettled operation can hold a target. Preserve
the canonical journal as text with bytewise comparison. The original owner
and operation identity remain available after settlement.

Reuse the existing journal with asynchronous I/O, including its distinction
between an acknowledged reservation and an observed terminal write. A lost
enrollment or reservation acknowledgement leaves the target held. Exact
readback can confirm an acknowledgement or terminal settlement after a
lost local reply. Closeout requires the exact claim, a closed and drained
journal, and an UPDATE of that same snapshot. The caller remains responsible
for verifying release and signed result evidence. W3C PROV's distinction
between an activity, its generation, and later observations helps explain
why reading a reservation cannot prove that a remote write finished.
[W3C PROV constraints](https://www.w3.org/TR/prov-constraints/)

Scope transactions to a single client with parameterized statements,
synchronous commit, and bounded lock and statement waits. Perform no
network dispatch inside a transaction. A local durable commit proves
persistence on that database's storage. A hosted service also needs
authoritative primary routing, verified durability across failover,
isolated credentials and grants, and a documented recovery procedure.
[node-postgres transactions](https://node-postgres.com/features/transactions) ·
[PostgreSQL WAL configuration](https://www.postgresql.org/docs/18/runtime-config-wal.html)

The first qualification uses synthetic operations, two clients over a local
PostgreSQL container, and a crash and restart of that container. Use only the
local loopback transport or synthetic responses. Hosted deployment, privilege
configuration, signed receipt storage, and changes to the live promotion and
reconciliation commands are separate work.
