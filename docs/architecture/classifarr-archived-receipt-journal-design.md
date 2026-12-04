# Archived receipts and PostgreSQL journal design

Reviewed December 4, 2026. This rehearsal pairs the existing archived GitHub
fixture with a disposable PostgreSQL 18 journal. The two synthetic releases
share one alias and one artifact digest. Exact release, operation, and
attempt identities distinguish them.

## Recommended stack

1. Load the checked-in archive seal and independent trust pins. Use the
   existing anonymous GitHub reader to verify repository identity, archive
   status, ref inventory, annotated objects, and original signed envelopes.
   [GitHub Git references](https://docs.github.com/en/rest/git/refs)
   [GitHub Git tags](https://docs.github.com/en/rest/git/tags)
2. Seed the disposable journal from separate scenario pins. Require a clean
   supervised writer exit, revoked write grants, a disabled writer login,
   no writer sessions, and an exact source fingerprint. Read the pinned
   primary in a bounded `REPEATABLE READ READ ONLY` transaction.
   [PostgreSQL transaction modes](https://www.postgresql.org/docs/18/sql-set-transaction.html)
3. Read the stopped journal before and after the GitHub export. Compare the
   exact operation, attempt, target, source revision, and digest. Accept
   settlement only for the matching signed result hash and a fenced,
   drained journal. Keep the unresolved operation and its shared alias held.
   W3C's provenance model informed keeping the provider evidence and the
   writer's activity independently attributable. [W3C PROV-DM](https://www.w3.org/TR/prov-dm/)

## Tradeoffs

| Approach | Benefit | Cost |
| --- | --- | --- |
| Archived GET-only provider plus a separately seeded journal | Exercises the real provider and exact reconciliation with no provider writes | Requires GitHub availability and does not reconstruct a historical production journal |
| Two short PostgreSQL snapshots around collection | Detects changed evidence without holding a transaction open during network reads | Adds a second read and depends on the checked writer fence |
| Shared alias aggregate with an open count | Communicates that one settled operation cannot clear a newer open claim | Details stay in private evidence |

The archive is owner-reversible, and the local checkpoint models a supervised
stop only for the fixture. Hosted writer permissions, historical production
drain, admission, recovery, and publication require separate evidence.
