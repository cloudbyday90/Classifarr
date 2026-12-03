# Discord delivery History ID design

The December 3, 2026 UUIDv7 readiness review traced completed and
confidence notifications to the shared Discord delivery service. The
confidence producer used the supplied ID in its first History lookup. The
service and v1 receipt formatter checked digits after string conversion.
That admitted some unsafe JavaScript numbers and values above PostgreSQL's
signed BIGINT maximum. The review first page also used that maximum as an
exclusive cursor, excluding a valid receipt at the maximum itself.
[Classification identity inventory](classification-uuidv7-backup-provenance-outcome.md) ·
[PostgreSQL numeric types](https://www.postgresql.org/docs/18/datatype-numeric.html) ·
[RFC 8259](https://www.rfc-editor.org/rfc/rfc8259.html#section-6)

| Approach | Benefit | Cost |
| --- | --- | --- |
| Check exact IDs at the producer and shared service | Stops an inexact input before a History query or a delivery attempt. | Requires consistent validation across the entry points. |
| Rely on the database alone | Keeps the existing call shape. | A rounded value can already identify another row before PostgreSQL receives it. |
| Introduce a new marker format now | Creates room for a different identifier. | Requires compatibility work for existing messages, retained bodies, and receipts. |

Use the shared canonical positive BIGINT validator. Safe integer inputs
remain compatible. Large inputs use exact decimal strings. Validate before
the producer reads History or fetches a channel, and again before the
shared service claims a receipt. Use the checked value for the same
producer's controls and any delegated notification. Reuse the validator
for v1 marker encoding and reading. The existing marker bytes, nonce, and
legacy nonce-only confirmation remain compatible. Snowflakes and library
IDs keep their own contracts.
[Discord API reference](https://github.com/discord/discord-api-docs/blob/main/developers/reference.mdx) ·
[Discord components](https://github.com/discord/discord-api-docs/blob/main/developers/components/reference.mdx) ·
[W3C Data on the Web Best Practices](https://www.w3.org/TR/dwbp/)

Keep the administrator review list in descending History ID order with a
25-item page and lookahead. Include the full positive BIGINT range when the
cursor is absent. A supplied cursor still returns only smaller IDs. Keep
the existing read-only transaction, response fields, and cursor string.

Verify inexact inputs perform no lookup on History, channel fetch, or
receipt claim. Exercise adjacent large IDs, the maximum, valid saved
messages, and malformed markers in isolated PostgreSQL with synthetic
Discord events. A refused proof leaves its saved delivery state intact.
Discord's nonce window is short, so the application continues to rely on
its durable receipt when settling earlier delivery attempts.
[Discord message reference](https://github.com/discord/discord-api-docs/blob/main/developers/resources/message.mdx)
