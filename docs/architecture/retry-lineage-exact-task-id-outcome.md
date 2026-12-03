# Exact retry transfer outcome

December 3, 2026 Eastern. Isolated PostgreSQL reproduced a refusal for
`9007199254740993` and `9223372036854775807` even when the worker held
the correct claim and the stored JSONB number was exact. The database
driver had decoded the number into a JavaScript value before the existing
comparison. [Design and tradeoffs](retry-lineage-exact-task-id-design.md)

The worker now extracts the saved reference as text from the locked
History row, checks it as a canonical positive BIGINT, and compares it
with the independently claimed task. The type check accepts JSON numbers
and strings. A stored spelling such as `41.0` is now refused. Claim fencing,
saved proof and item checks, ownership checks, transaction semantics, and
routing admission continue to govern the transfer.

| Case | Verified outcome |
| --- | --- |
| Exact legacy numeric reference | The protected worker transferred the expected owners in the presence of an adjacent large task and at the BIGINT maximum. The saved linked ID preserved its exact digits and JSON type. |
| Exact string reference | The protected worker accepted the same large ID as a decimal string. |
| Adjacent ID, missing proof, decimal, object, or overflow | Each returned the existing refusal category and left History, ownership, and proof unchanged. |
| PostgreSQL failure after the request write | The transaction rolled back the partial transfer, with no routing call. The existing lost acknowledgement case still recovered the committed result. |

Seventy-one isolated PostgreSQL checks passed across the protected worker,
History, historic refresh reconciliation, and correction lifecycle suites.
Another 103 focused server unit tests passed. Astra reviewed the locked
authority check and recommended comparing the stored JSONB text across
rollback to detect rounding hidden by the database driver. The tests now
compare that text. The ownership inventory retained its analysis classification.
[Worker integration coverage](../../server/src/__tests__/integration/retry-lineage-producer.test.mjs)

## Next recommended item

Design a bounded, read-only assessment of historical `source_relationship`
refusals. Count cases with an exact current source link, a retained proof,
and matching owners separately from cases where that evidence is missing.
Use those results to decide whether a recovery command is warranted. A
UUIDv7 migration still needs a concrete portable-identity requirement.
[UUIDv7 readiness assessment](classification-uuidv7-readiness-outcome.md)
