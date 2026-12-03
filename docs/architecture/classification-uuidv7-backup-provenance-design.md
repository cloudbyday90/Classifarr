# Classification identity readiness and backup provenance design

The December 3, 2026 refresh follows the November UUIDv7 assessment. The
current schema retains sequence-backed BIGINT History IDs. The intake,
manual routing, and two reclassification History links now use BIGINT.
These fixes preserve exact row selection. They leave the identity format
used by receipts, Discord, and configuration backup provenance in place.
[Preliminary assessment](classification-uuidv7-readiness-outcome.md) ·
[Updated relational inventory](queue-task-identity-inventory-outcome.md)

A configuration backup carries `classification_evidence.source_classification_id`
when it includes evidence. It has no History rows. Restore treats that ID
as a record of where the evidence came from. Destination configuration
IDs can remap during restore. The source History ID can survive even when
the destination database has no corresponding row.
[Backup snapshot](../../server/src/services/backupSnapshot.mjs) ·
[W3C PROV data model](https://www.w3.org/TR/prov-dm/)

Plaintext and decrypted backups both parse JSON numbers with JavaScript.
An integer outside the safe range can already have rounded by the time the
restore binds it to the BIGINT column. Quoted canonical decimal text lets
the same boundary preserve exact large references.
[JSON number interoperability](https://www.rfc-editor.org/rfc/rfc8259.html#section-6)

| Approach | Benefit | Cost |
| --- | --- | --- |
| Validate at restore preflight | Keeps exact historical provenance and rejects ambiguous numbers before acquiring restore ownership. | An invalid archive must be regenerated from a trusted source. |
| Clear an invalid reference | Can import other data from the same archive. | Loses the original evidence link and can mask corruption. |
| Add a UUID mapping to the archive | Could support an independently generated identity with a concrete use case. | Requires a new mapping, archive compatibility, and recovery design. |

Reuse the shared positive PostgreSQL BIGINT validator. Allow absent and
null source references, safe positive numeric values, and canonical
positive decimal strings through PostgreSQL's BIGINT maximum. Preserve the
supplied exact reference and existing merge behavior. Apply the check at
interactive and maintenance admission and at the shared restore preflight.
Return the existing validation error form without the saved value. Keep
the archive version and encryption layout compatible.

Qualify export, plaintext and encrypted restore, and merge/replace behavior
with disposable PostgreSQL. Use adjacent large IDs, the BIGINT maximum,
safe legacy numbers, and absent provenance. A refused restore should leave
its prior evidence, configuration, and restore gate intact.
[PostgreSQL backup and restoration](https://www.postgresql.org/docs/18/backup-dump.html)

Audit Discord delivery admission separately. Establish a public or
cross-installation identity requirement before introducing UUIDv7 to
classification. If that requirement emerges, qualify a separate UUIDv7
identifier with legacy resolution and full-data recovery. PostgreSQL 18
provides native `uuidv7()`. PostgreSQL 17's native generation differs.
UUIDv7 contains a timestamp, and access still depends on authorization.
[PostgreSQL 18 UUID functions](https://www.postgresql.org/docs/18/functions-uuid.html) ·
[PostgreSQL 17 UUID functions](https://www.postgresql.org/docs/17/functions-uuid.html) ·
[RFC 9562](https://www.rfc-editor.org/rfc/rfc9562.html) ·
[W3C Data on the Web Best Practices](https://www.w3.org/TR/dwbp/)
