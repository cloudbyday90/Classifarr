# Shared custody for v1 and v2 release receipts

The offline rehearsal uses one explicitly enrolled alias at a time. A
trusted crosswalk pins the v1 repository ID and Docker Hub target, the
v2 provider instance and repository ID, and the exact v2 authority and
image target. This slice requires the same immutable repository and
release ID strings in both versions. The image repository and tag must
match. Pin both Ed25519 keys and the v2 issuer and purpose alongside the
crosswalk. The enrolled authority pair defines physical equivalence. Similar
names, equal digests and receipt-provided identity confer no equivalence.
[V2 wire design](classifarr-release-receipt-v2-design.md)

## Admission and compatibility

Verify each contender's exact signed intent with independently supplied
trust. Derive a custody key from the enrolled publisher, the unchanged
release ID, the operation kind and the pinned physical target. Use a
separate, versioned hash domain for this key. Each admitted record keeps
its original wire version, operation ID, attempt ID and exact receipt
hashes. A custody match grants no trust in the other version's bytes.

Activate the selected scope in one `BEGIN IMMEDIATE` transaction. The
rehearsal assumes the old writer has already stopped. Install a durable
fence in the legacy scratch admission table and account for every retained
claim in the target, including terminal ones. A legacy claim needs an
exact caller-pinned v1 binding and authenticated receipt prefix. A
terminal claim also needs the original confirmed result and matching
result hash. Account for up to 1,000 legacy claims and 3,000 retained receipt
rows. In this single-target fixture, unowned receipts and receipts linked
to another target hold the scope. Missing or conflicting proof, exceeded
bounds, and unqualified reconciliation also hold the scope. Preserve original
legacy rows and receipt bytes.
The rehearsal offers no override or release of an ambiguous hold.

Once active, reserve one operation per custody key and one open write per
physical target. Different signed attempts or wire versions cannot acquire
a spent key. Return the stored state on an exact replay. Only the process
that confirms the new hold and then the durable start can call the stub
effect. After the stub acknowledges success, settle only with the exact
original signed intent and a confirmed, authenticated result chain.
An interrupted or uncertain start remains held across restart. Retain an
authenticated unconfirmed result while keeping the target held. Observing a
result later does not grant a new dispatch. The old admission path stays
fenced on the successful cutover and on rollback to the old binary.
A failed activation transaction leaves its pre-cutover state intact.

## Options and recommendation

| Option | Benefit | Cost |
| --- | --- | --- |
| Shared custody with explicit enrollment | One durable decision across wire versions, preserving old evidence | Requires authenticated legacy evidence and holds ambiguous scopes |
| Independent keys and stores | Simple version isolation | Gives an equivalent operation a second path to write |
| Rewrite old journal keys or receipts | Looks like one storage format | Reinterprets signed evidence and can discard unresolved work |

Use the explicit mapping, authenticated intent, atomic reservations, and
durable old-writer fence in disposable SQLite. Exercise distinct worker
processes with a stub effect before designing hosted storage migration.
Database fencing cannot drain a writer that sent a request before cutover.
Production activation still needs a separately qualified writer inventory,
quiescence evidence, migration and rollback plan.

## Official guidance reviewed December 4, 2026

- SQLite documents write serialization and `BEGIN IMMEDIATE` contention.
  A busy or failed transaction grants no positive admission.
  [SQLite transactions](https://www.sqlite.org/lang_transaction.html) ·
  [SQLite isolation](https://www.sqlite.org/isolation.html)
- W3C provenance and version guidance informs the separation between
  stable custody identity and the original version-specific receipts.
  [W3C Data on the Web Best Practices](https://www.w3.org/TR/dwbp/)
