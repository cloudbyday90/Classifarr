# PostgreSQL custody migration rehearsal

Move the v1 and v2 shared custody decision into a disposable PostgreSQL
primary and synchronous standby. Enroll two aliases through explicit
identity and key pins. Exercise the old PostgreSQL writer on the Classifarr
alias it supports. Use synthetic records for the second alias to qualify
how historical evidence is assigned. The rehearsal uses no registry or
production credentials.
[SQLite custody outcome](classifarr-release-receipt-shared-custody-outcome.md)

## Cutover and dispatch

1. Disable the synthetic old writer's dedicated login, observe its process
   exit, and confirm its sessions have ended. The process check establishes the
   rehearsal boundary. PostgreSQL's session view cannot account for a
   registry request already dispatched by a real writer.
2. Lock the legacy claim table against writes during cutover. Recheck
   login and session state, revoke the old writer role, and import the
   custody decisions in the same transaction. A failure rolls back the
   role revocation and all imported state. The earlier login pause remains.
3. Check up to 1,000 legacy claims and 1,000 separately supplied receipt chains.
   Authenticate each signed envelope and bind it to the exact
   claim target, owner, operation, source, and digest. A terminal claim
   also needs the saved result hash and its fenced and drained journal.
   A missing receipt for a known claim or an authenticated orphan holds
   its enrolled target. Evidence of unknown origin holds every enrolled
   target. Cross-target contradictions hold every target they identify.
4. Keep the source claims and receipt bytes intact. Use PostgreSQL `bytea`
   for the signed bytes, a unique custody key for each operation, and a
   partial unique index for each open target. Check receipt phases against
   the state at commit and verify the complete saved chain on replay.
   Preserve signed unconfirmed results while keeping the operation held.
5. Write with `remote_apply` and require exact primary and standby readback
   of the scope, legacy grant fence, owner, state, and saved receipt bytes
   before a dispatch. A lost start acknowledgement confers no write
   authority. Stop the original primary before promoting the standby. The
   promoted database can report saved evidence and must refuse new dispatch
   until a distinct standby is verified.

## Options and recommendation

| Option | Benefit | Cost |
| --- | --- | --- |
| One fenced PostgreSQL gate | Maintains a common decision and preserves original signed evidence through controlled failover | Requires a trusted receipt inventory, supervised cutover, and synchronous replication latency |
| Copy claims and switch clients gradually | Simpler rollout coordination in the short term | Leaves two possible write authorities and can omit unresolved work |
| Require a fresh start for every historical release | Avoids importing ambiguous proofs | Loses exact replay and can repeat a completed write |

Use a bounded migration transaction and an independently pinned standby
readback. Keep these qualification modules outside publisher workflows.
This design assumes a controlled fixture administrator, a trusted adapter
and fixed database endpoints. The database checks the phase structure and
the adapter checks signatures. A hosted design must establish the writer
inventory, credential fence, source receipt completeness, and failover
authority independently.

## Official guidance reviewed December 4, 2026

- PostgreSQL table locks let cutover exclude concurrent legacy writes, and
  `remote_apply` waits for the synchronous standby to replay a commit.
  [Explicit locking](https://www.postgresql.org/docs/18/explicit-locking.html) ·
  [Partial indexes](https://www.postgresql.org/docs/18/indexes-partial.html) ·
  [WAL settings](https://www.postgresql.org/docs/18/runtime-config-wal.html)
- PostgreSQL describes fencing a former primary and recreating a standby
  after promotion. The rehearsal verifies the no-standby refusal.
  [PostgreSQL failover](https://www.postgresql.org/docs/18/warm-standby-failover.html)
- Preserve each original proof and its version, following W3C guidance on
  provenance and version history.
  [W3C Data on the Web Best Practices](https://www.w3.org/TR/dwbp/)
