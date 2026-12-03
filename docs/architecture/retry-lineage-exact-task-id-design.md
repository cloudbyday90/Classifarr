# Exact task IDs for locked retry transfer

Retry lineage attaches request and webhook ownership to the classification
that successfully replaces an earlier History row. The worker locks the
active task claim and the source History row. It compares the saved
`replacement_task_id` with the independently claimed task. Legacy JSONB
numbers above JavaScript's safe range can round when PostgreSQL returns
the full metadata object, so valid exact references can be refused.
[History Retry Task verification](history-replacement-task-id-outcome.md)

## Transfer boundary

Extract the saved value as text from the existing locked History read.
Admit JSON numbers and strings only when the stored text is a canonical
positive PostgreSQL BIGINT. Compare it with the exact task ID supplied by
the claim guard. An alternate spelling such as `41.0` fails the canonical
check even though a JavaScript number can represent its value exactly.

The saved ID remains one check within the transfer. The active claim,
deadline, proof for that task and source, item identity, original request
and webhook ownership, and unfinished replacement must all agree. The
row lock and transfer transaction protect the check and ensuing writes.
The worker does not select a task using the saved metadata. A historical
ID already rounded in storage requires independent recovery evidence.

The change applies only when a claimed retry is already attempting a
lineage transfer. An otherwise eligible ordinary classification has no
new work. A link mismatch or unavailable proof keeps the existing refusal
behavior. A database error before commit rolls back the transfer, and a
lost commit acknowledgement continues to use the existing claim-bound
replay. Queue deadlines, attempt limits, query bounds and routing admission
stay in their existing services. Completion requires the same transaction
to save the replacement and its proof and to move the expected owners.

## Options

| Option | Benefit | Cost |
| --- | --- | --- |
| Exact text from the locked row, followed by canonical validation | Admits legitimate legacy BIGINT links and keeps the claimed task as authority | Alternate saved spellings that previously decoded to safe integers are refused |
| Keep the safe-integer boundary | Leaves old rejection behavior in place | Refuses valid stored BIGINT links |
| Normalize or rewrite legacy references | Could broaden historical compatibility | Needs a separate recovery policy and evidence that each rewritten ID describes the intended task |

Use a typed path projection, the existing canonical validator, exact
comparison with the independently claimed ID, and the existing atomic
transfer. Qualify adjacent tasks, the BIGINT maximum, missing proof,
noncanonical values, and rollback with real PostgreSQL and synthetic
classification and routing results.

## Standards reviewed December 2026

- PostgreSQL can extract JSONB path values as text and lock the selected
  row through the transfer. [JSON functions](https://www.postgresql.org/docs/18/functions-json.html) ·
  [Explicit locking](https://www.postgresql.org/docs/18/explicit-locking.html)
- RFC 8259 and I-JSON document the exact interoperable integer range.
  OWASP distinguishes validation of an identifier from authorization
  to act on it. [JSON interoperability](https://www.rfc-editor.org/rfc/rfc8259.html) ·
  [I-JSON](https://www.rfc-editor.org/rfc/rfc7493.html) ·
  [OWASP input validation](https://cheatsheetseries.owasp.org/cheatsheets/Input_Validation_Cheat_Sheet.html)
- W3C guidance on provenance supports keeping the recorded reference and
  evidence of the transfer distinguishable. [W3C Data on the Web Best Practices](https://www.w3.org/TR/dwbp/)
