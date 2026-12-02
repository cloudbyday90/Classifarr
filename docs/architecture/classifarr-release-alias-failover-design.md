# Classifarr release alias failover design

PostgreSQL documentation and source were reviewed December 2, 2026.
With a configured synchronous standby, `remote_apply` waits for the commit
to be durable and visible on that standby. Canceling a synchronous wait can
leave a commit visible on the primary even when the standby has never received
it. A local commit response or local readback alone cannot prove failover
durability. PostgreSQL also calls for isolating the former primary before
promoting a standby to prevent concurrent primaries.
[WAL commit modes](https://www.postgresql.org/docs/18/runtime-config-wal.html) ·
[Synchronous wait implementation](https://doxygen.postgresql.org/syncrep_8c_source.html) ·
[PostgreSQL failover](https://www.postgresql.org/docs/18/warm-standby-failover.html)

| Option | Benefit | Cost |
| --- | --- | --- |
| Single-primary store | Simple and adequate for a local restart rehearsal. | Primary storage loss can lose reservation evidence. |
| Synchronous standby and exact readback | Confirms the exact journal survives promotion of the named standby. | Adds latency and interrupts publisher availability when the peer is unavailable. |
| Asynchronous standby and immediate promotion | Less impact on write latency. | Could lose a reservation that previously authorized a registry write. |

Qualify one administratively configured primary and one physical standby.
Use the existing store and canonical journal. Callers select replicated
mode by supplying the trusted standby connection. A replicated write requires
an available standby, uses `remote_apply`, and treats a commit notice as an
uncertain acknowledgement. Authority-dependent reads compare the exact
claim, journal, and settlement across the primary and standby and verify
their roles. An unavailable or divergent standby keeps the publisher closed.
A commit during an interruption can still be present locally. It cannot
authorize a dispatch or prove durable settlement from that copy alone.
Checking the reservation before recording a write reflects W3C PROV's
ordering of generation, use, and invalidation.
[PostgreSQL replication settings](https://www.postgresql.org/docs/18/runtime-config-replication.html) ·
[W3C PROV constraints](https://www.w3.org/TR/prov-constraints/)

Keep schema ownership with an administrator. Grant a writer read access,
enrollment columns, and updates to the journal and result hash. Grant an
observer read access only. Neither role owns schema objects. Column grants
protect claim identity and prevent deletion. The trusted writer still
enforces journal transitions, verifies the signed result, and holds the
credentials used by the adapter. A writer allowed to submit arbitrary SQL
can change its writable columns. Production use requires isolating that
credential or moving the transition authority into a database interface.
[PostgreSQL object privileges](https://www.postgresql.org/docs/18/ddl-priv.html) ·
[Column grants](https://www.postgresql.org/docs/18/sql-grant.html)

Use disposable nodes, synthetic claims, and no registry credentials. Stop
the old primary and verify it is stopped before promotion. Check retained
state with a fresh observer connection. The promoted node can be inspected,
but publisher admission stays closed until a new synchronous standby is
qualified. Endpoint provenance, automated failover, and hosted grants remain
separate from this local qualification.
