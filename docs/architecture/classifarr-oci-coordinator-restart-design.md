# Durable authority for OCI coordinator restart

## Scope and contract

Rehearse coordinator process restart on the disposable loopback registry. Use
a separate witnessed SQLite authority with its own files and fixed registry,
route and original publisher-custody binding. The fixture supplies the original
authority file identities and expected scope. A coordinator always reopens the
existing authority. Initialization is a separate fixture setup step.

Reserve the next generation and one gateway owner atomically before sending a
grant. The authority stores the exact grant's fingerprint and no credentials.
The issuing authority connection binds its reservation to the actual child
process and records retirement only after observing that child exit cleanly.
A second coordinator cannot clear the entry with a copied grant. An outstanding
owner, stale authority files or a failed witness check denies acquisition. A
crash or an unavailable write result leaves the reservation in place.

The gateway verifies a versioned grant against the independent authority at
startup and before forwarding. Durable launches require their enrolled
authority context. Keep the existing custody, least-privilege role
and one-shot permit checks. Use the recorded OCI outcome for recovery. Visible
bytes, an empty job queue, a free listener or the absence of an old PID cannot
release an outstanding owner. Preserve the existing request limits, deadlines
and zero automatic write retries. This is local developer tooling.

## December 2026 research and tradeoffs

| Approach | Benefit | Cost or limitation |
| --- | --- | --- |
| Persist a generation in the coordinator or queue snapshot | Simple restart. | A restored snapshot can bring back an older grant. An independent current authority supplies freshness. [NIST Zero Trust Architecture](https://csrc.nist.gov/pubs/sp/800/207/A/final) |
| Maintain a witnessed authority and reserve in one transaction | Serializes acquisition and preserves the owner across process loss. | Adds two local database files and a dependency at the forwarding boundary. Coherent rollback of the ultimate authority requires another trust anchor. [SQLite transactions](https://sqlite.org/lang_transaction.html) · [SQLite atomic commit](https://sqlite.org/atomiccommit.html) |
| Clear ownership only after exact exit observation | Preserves the distinction between an issued grant and verified retirement. | A crash that loses the observation can block further writer admission even when the old process has stopped. [Node.js child processes](https://nodejs.org/api/child_process.html) · [W3C PROV-DM](https://www.w3.org/TR/prov-dm/) |

Use separately witnessed authority, private IPC and the original publisher
journal. Record grant issuance and retirement as separate events, following
the W3C provenance distinction between generation and invalidation. Qualify
actual clean and interrupted restarts, stale-grant replay, one-sided authority
rollback and overlapping acquisition. Verify provider requests before and after
authority is withdrawn at the dispatch barrier. Trusted private process launch
protects the grant in this fixture. Independent verification of listeners and
coordinated rollback of both authority files require separate evidence.
