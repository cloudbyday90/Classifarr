# Classification identity readiness and backup provenance outcome

On December 3, 2026, the inventory refresh started at `68ff88d9f`.
The schema checked in on `main` still uses sequence-backed BIGINT for
`classification_history.id`. It declares 14 direct History foreign keys.
The three widening migrations cover the four former INTEGER links in
intake receipts, manual routing, and both reclassification tables.
[Readiness assessment](classification-uuidv7-readiness-outcome.md) ·
[Backup provenance design](classification-uuidv7-backup-provenance-design.md)

| Boundary | Current state | Implication for UUIDv7 |
| --- | --- | --- |
| History API and ordering | The client preserves large decimal strings. The list orders by `created_at DESC, id DESC`. | Carry a future identifier alongside the existing order and cursor rules. |
| Configuration archive | Evidence may carry a source History ID. The archive omits the History rows. | Preserve provenance as stored. Full-data recovery needs separate evidence. |
| Receipts and current-review evidence | Persisted frames and receipt queries bind the History ID as canonical decimal text. | A new identifier needs a versioned resolver. Retained proof keeps its original representation. |
| Discord | Active answer and completed controls already cover adjacent large IDs and the BIGINT maximum. The delivery marker and review cursor still carry decimal IDs. | Qualify malformed producer inputs separately, and preserve saved-message and replay behavior in any future format change. |

Astra confirmed that restore previously passed `source_classification_id`
directly to PostgreSQL after JSON parsing. An unsafe numeric value could
have rounded before the database bind. The interactive and maintenance
entry points now reject it before they acquire a restore session. The
maintenance input and shared table restore use the same reference check.
The validator works on parsed safe integer numbers and canonical decimal
strings. The archive retains its existing JSON parser and format.
[Shared restore validation](../../server/src/services/backupRestoreReferences.mjs)

Isolated PostgreSQL export and import tests verified plaintext replace
and encrypted merge. Adjacent IDs above the JavaScript safe range and
BIGINT maximum remained distinct through both paths. A safe legacy numeric
reference and null also survived. The destination had no History rows for
the large references. Both invalid archives returned HTTP 400 with a field
name and preserved the existing evidence and restore gate. Unit tests
covered the validation bounds, plaintext and encrypted maintenance input,
and refusal before acquiring a maintenance session.
[PostgreSQL and HTTP tests](../../server/src/__tests__/integration/backup-lifecycle.test.mjs)

105 focused unit tests and 36 integration tests passed. The modified
server files passed ESLint and server type checking. Draft PR #601 was the
only open PR. Its contract already exists on `main` and passed 42 Node
and three Python checks. There were no open Dependabot PRs.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)

Next, qualify malformed History IDs at Discord delivery admission. The
pending producer uses exact normalization, while the completed and
confidence producers and the delivery marker still accept some inexact or
out-of-range values. The review found no observed misdelivery. Exercise
those producers and the saved-message reader in isolation before choosing
a UUIDv7 use case. The History schema, archive format, and external IDs
retain their existing contracts.
[Discord delivery admission](../../server/src/services/discordDeliveryService.mjs) ·
[Discord marker](../../server/src/services/discordDeliveryMarker.mjs)

The follow-up now guards Discord delivery admission and includes the
maximum BIGINT receipt on the first review page.
[Discord delivery History ID outcome](discord-delivery-history-id-outcome.md)

## December 11 follow-up

The user decided to replace every sequence-backed primary key with UUIDv7.
The [program record](uuidv7-key-replacement-program-design.md) keeps this
inventory's rules: retained provenance keeps its stored representation, and
full-data recovery needs evidence beyond the configuration archive.
