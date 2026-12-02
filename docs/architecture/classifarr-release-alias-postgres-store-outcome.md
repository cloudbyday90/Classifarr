# Classifarr release alias PostgreSQL store outcome

On December 2, 2026, the adapter qualified against a disposable PostgreSQL
18.6 Alpine container. The fixture used the locally cached digest
`sha256:d3e1620b530c944afa6e887d22eb899824da68e19c52024bf98f5220c88a65b2`
and two independent connection pools with loopback access. The adapter uses
the same canonical journal and state transitions as the SQLite qualification.
[Store design and source review](classifarr-release-alias-postgres-store-design.md)

- Competing connections obtained one complete enrollment. An interrupted
  transaction before commit left no row visible. When the client lost the
  reply after commit, the claim and journal remained together and blocked
  enrollment of a successor.
- A second client closed new dispatch while a synthetic write was pending.
  The stale compare-and-set failed. Settlement stayed blocked until the exact
  reply was recorded. A mismatched claim and a different terminal result were
  refused. A settled operation could not enroll again.
- A lost reservation reply caused zero sends. The committed reservation
  survived a forced stop and restart of PostgreSQL. Fresh pools read the same
  bytes and the writer remained held.
- Exact readback recovered post-commit acknowledgement and settlement faults.
  The injected faults dropped the local acknowledgement after PostgreSQL
  committed. The network response itself was synthetic.

The fixture removed its container and data volume. The qualification covers
single-primary durability and the adapter contract. Hosted failover, provider
custody, and production reconciliation remain separate. No hosted database,
live registry, release workflow, or deployment was used.
[PostgreSQL integration tests](../../scripts/__tests__/release-alias-postgres-store.integration.mjs)

All five PostgreSQL integration cases and 75 release and security workflow
tests passed. The tooling suite passed 260 tests, with one Linux-only case
skipped on Windows. Markdown, workflow, and copyright checks passed.

Draft PR #601 was the only open PR. Its branch still contains the original
design document and its receipt contract is already on `main`. There were no
open Dependabot PRs.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)

Next, qualify lossless store failover and writer privileges on synthetic
infrastructure. Verify that the promoted database preserves acknowledged
reservations and ambiguous writes before admitting another publisher. Then
verify provider-side grants and rehearse staging-to-public publication before
enabling hosted recovery.
