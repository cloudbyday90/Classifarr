# OCI admission authority design

The [custody evidence inventory](classifarr-oci-custody-evidence-inventory-outcome.md)
showed that the publisher can restore both SQLite custody files together. If
the observer dies before saving a receipt, the pending checkpoint cannot
establish whether the alias admission committed. Qualify an alternative in
the disposable PostgreSQL fixture with one enrolled synthetic alias request.

## Commit and projection

Use the existing signed publisher-request verifier. Pin the exact approved
bytes, scope, enrollment, previous head, and job and effect IDs at bootstrap.
Derive a transition ID and resulting head from the canonical enrollment and
request. An immutable PostgreSQL row records the transition. The protected
function locks the enrolled scope, checks exact request bytes and the original
head, and inserts once. Its commit is the admission boundary. Exact retries
return the same transition. Substituted requests or scopes are refused.

The schema owner has no login. The submitter may execute only the scoped
function. It uses a fixed search path and has no public execution grant. The
projector reads through a view using a separate role with no base-table or
function write privileges. The projection verifies the returned record
against the independently supplied enrollment. An empty or known baseline
SQLite projection can apply the row in one local transaction. Copying the
same record is a no-op. A conflicting record or incorrect local pin stays
untouched for investigation. Local projection state cannot authorize admission
or override an uncertain registry write. Absent or unavailable authority data
leaves projection work held. Registry I/O is outside this prototype.

| Case | Expected result |
| --- | --- |
| Submitter dies before commit | A fresh reader sees no admission. The projection stays empty, and an exact retry can acquire the same scope. |
| Submitter dies after PostgreSQL confirms commit but before replying | A fresh reader gets the exact committed transition. Competing exact retries give one durable result. |
| Local projection missing or restored to its previous baseline | The authenticated authority record reconstructs the same queued alias and cursor. |
| Local projection conflicts or authority evidence is wrong | Hold without replacing local evidence or changing the authority. |

Use generated credentials over the disposable loopback fixture and bound the
test sessions, lock waits, and request size. Test local synchronous durability
with a single primary. The fixture controls the submitter sessions and their
commit setting. PostgreSQL lets a client change `synchronous_commit`, so a
deployed authority would need to own its database sessions. The prototype uses
an application reply-loss barrier and separate database connections.
Cross-store atomicity, authority failover, and rollback by privileged authority
administrators require separate designs.

## Options and recommendation

| Option | Benefit | Cost |
| --- | --- | --- |
| Keep publisher SQLite authoritative | Preserves the current publisher and its dependencies | Loss before the external receipt still requires a hold |
| Add another observer after commit | Can retain evidence in another store | Preserves an interval between the commit and the evidence becoming durable |
| Make one protected PostgreSQL transaction authoritative | Gives a fresh reader a durable result even if the local publisher has no projection | Adds a database dependency and requires publisher integration, fencing, and an authority restore policy |

Qualify the third option locally. PostgreSQL documents atomic visibility,
local WAL synchronization, row locks, and safe grants for privileged functions.
W3C PROV distinguishes how an authoritative record is generated from how a
later artifact derives from it. That maps to the admission transaction and
its local projection. Sources verified December 5, 2026.
[PostgreSQL transactions](https://www.postgresql.org/docs/18/tutorial-transactions.html)
[PostgreSQL WAL settings](https://www.postgresql.org/docs/18/runtime-config-wal.html)
[PostgreSQL function privileges](https://www.postgresql.org/docs/18/sql-createfunction.html)
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/)
