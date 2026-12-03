# Cross-installation History provenance design

Classifarr's configuration archive can carry classification evidence to another
installation. The archive contains the evidence's exact source History ID.
Each installation assigns its own History IDs, so the same number can identify
different media on two systems. This rehearsal checks whether the restore
and the policy purpose quality reader rely on that number as a local link.
[Readiness assessment](classification-uuidv7-readiness-outcome.md) ·
[Archive provenance validation](classification-uuidv7-backup-provenance-outcome.md)

## Boundary and verification

Seed two disposable PostgreSQL databases with different History rows at the same
BIGINT ID above JavaScript's safe range. Export a production configuration
snapshot with eligible genre evidence from the first database. Serialize it,
admit it through the maintenance restore input, and merge it into the second
database through the normal restore lifecycle. Merge keeps the colliding
destination library and History row available for comparison.

Require verified completion, exact preservation of the source reference, and
remapping of the imported library. Compare all destination History rows before
and after restore and after the policy purpose quality read. The quality read
should count the evidence for its imported library and give the unrelated
destination library zero credit. The regression uses synthetic records and
leaves production IDs, APIs, and archive formats in place.

## Official guidance reviewed December 2026

- W3C PROV describes provenance as information about the entities and activities
  that produced something. Classifarr can preserve a source reference as
  evidence without resolving it as a destination record. The W3C's persistent
  identifier guidance becomes directly relevant if Classifarr offers a durable
  cross-installation link. [W3C PROV Data Model](https://www.w3.org/TR/prov-dm/) ·
  [W3C Data on the Web Best Practices](https://www.w3.org/TR/dwbp/)
- UUIDv7 carries a millisecond timestamp. A future exposed identifier would need
  a timestamp privacy review and independent authorization. PostgreSQL 18 and
  Node.js 24 provide UUIDv7 generators. Generator availability solves identity
  creation; a portable lookup still needs a resolver and a lifetime contract.
  [RFC 9562](https://www.rfc-editor.org/rfc/rfc9562.html) ·
  [PostgreSQL 18 UUID functions](https://www.postgresql.org/docs/18/functions-uuid.html) ·
  [Node.js 24 crypto](https://nodejs.org/download/release/v24.21.0/docs/api/crypto.html)
- A configuration restore qualifies configuration and its optional evidence.
  Recovery of a History identity scheme requires a full-data exercise covering
  retained rows, foreign keys, embedded references, and rollback.
  [PostgreSQL logical backups](https://www.postgresql.org/docs/18/backup-dump.html)

## Recommendation stack

| Option | Benefit | Cost or limitation |
| --- | --- | --- |
| Exact BIGINT and historical provenance, with a collision regression | Keeps current consumers and verifies the archive contract | The reference alone cannot locate the source record on a different installation |
| Add an independently generated identifier for a named consumer | Supports a defined portable or public lookup alongside local keys | Requires a resolver, uniqueness and lifecycle rules, authorization, and recovery tests |
| Replace the History primary key | Gives local joins and portable identity a single key | Requires mapping relational and embedded references and preserving legacy URL, message, and receipt behavior |

Astra recommends the first option for the existing archive consumer. A named
consumer that needs to dereference History across installations would justify
qualifying an additive identifier next. Primary-key replacement requires a
separate operational case and representative full-data recovery evidence.
[Verification outcome](classification-uuidv7-cross-installation-outcome.md)

## Criteria for a portable History lookup

Review each potential consumer against the resource it actually resolves.
The lookup needs an originating installation or another explicit authority,
a lifetime for saved references, and authorization at the serving endpoint.
An archive can preserve provenance without providing a lookup. A full database
restore can continue serving the same local IDs from a replacement host.
Two installations that independently create History rows would need a way to
distinguish them only if a consumer combined or resolved their records.

If such a consumer appears, compare an authenticated URL on the originating
instance, an installation-scoped reference, and an additive UUIDv7 first.
A URL uses the existing API and depends on the stability of its origin.
A scoped reference can distinguish sources but requires a maintained mapping
to their endpoints. A UUIDv7 provides independently generated identity and
still requires a resolution service and a retention contract. W3C recommends
stable dereferenceable identifiers for resources shared on the Web, and RFC
9562 keeps identifier possession separate from authorization.
[W3C Data on the Web Best Practices](https://www.w3.org/TR/dwbp/) ·
[RFC 9562](https://www.rfc-editor.org/rfc/rfc9562.html)
