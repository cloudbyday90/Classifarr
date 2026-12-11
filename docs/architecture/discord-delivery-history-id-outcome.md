# Discord delivery History ID outcome

On December 3, 2026, Classifarr's UUIDv7 readiness follow-up closed two
Discord BIGINT gaps. Completed and confidence producers now validate the
History ID before a History read or channel fetch. The shared service
checks the ID before receipt admission, and the v1 marker and retained
body checks use the same positive BIGINT boundary. The administrator
review page includes BIGINT maximum when the cursor is absent and applies
an exclusive bound to every explicit cursor.
[Design](discord-delivery-history-id-design.md) ·
[Previous readiness outcome](classification-uuidv7-backup-provenance-outcome.md)

| Case | Result |
| --- | --- |
| Unsafe JavaScript number, overflow, or coercible input | Producer and service tests refused the input before the History read, channel fetch, or receipt claim. |
| Adjacent large IDs and BIGINT maximum | PostgreSQL stored distinct receipts. A restarted service confirmed each exact message without a resend. |
| Invalid v1 marker with a matching nonce | Confirmation failed and the stored receipts were preserved. The marker could not fall back to nonce-only matching. |
| Missing versus explicit maximum review cursor | The first page included the maximum receipt. An explicit cursor at that same ID excluded it. All 53 high-ID records paged exactly once. |

Existing valid marker bytes, nonce-only legacy confirmations, provider
cooldown, retained-body replay, receipt admission, and compact and completed
message controls passed their focused coverage. The review retained the
administrator requirement, 25-item page, read-only transaction, and exact
decimal-string cursor. No Discord message was sent to a live channel.
[Delivery integration tests](../../server/src/__tests__/integration/discord-delivery.test.mjs) ·
[Review integration tests](../../server/src/__tests__/integration/discord-delivery-review.test.mjs)

189 focused unit tests and 142 isolated PostgreSQL integration tests passed.
The changed code passed ESLint and server type checking. Astra reviewed
the checked ID through the producer delegates, persisted marker, and
pagination bound. Draft [PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)
was the sole open PR. Its contract is already on `main` and passed the
local Node and Python checks. There were no open Dependabot PRs.

The next decision is which classification use case needs an independently
generated identifier. If cross-installation references or a public
identifier justify it, qualify a separate UUIDv7 identity alongside the
existing History key. Verify legacy URL, message and receipt resolution,
supported PostgreSQL versions, and full-data recovery before considering a
primary-key migration.
[UUIDv7 readiness assessment](classification-uuidv7-readiness-outcome.md) ·
[RFC 9562](https://www.rfc-editor.org/rfc/rfc9562.html)

## December 11 follow-up

The user decided to replace every sequence-backed primary key with UUIDv7.
Sent Discord messages keep their decimal History IDs and resolve through a
retained legacy ID, as the
[program record](uuidv7-key-replacement-program-design.md) describes.
