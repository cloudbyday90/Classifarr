# Archived receipt and PostgreSQL journal outcome

The December 4, 2026 rehearsal read five original signed envelopes
anonymously from the pinned archived GitHub fixture. It compared them
with a separately seeded PostgreSQL 18.6 journal after the synthetic
writer exited and lost its login and write grants.
[Design and tradeoffs](classifarr-archived-receipt-journal-design.md)
[Archived provider fixture](classifarr-archived-receipt-fixture-outcome.md)

| Check | Observed result |
| --- | --- |
| Exact binding | Both operations matched the expected alias, operation ID, owner, source revision, and image digest. The settled operation also matched the signed result hash and verified as drained. |
| Alias status | Two claims were verified. One was settled and one remained open, so the shared alias stayed held. |
| Stop and read boundaries | Collection refused a checkpoint without observed process exit or with a retained legacy grant. The observer used two read-only, repeatable-read snapshots and could not update a row. |
| Changed evidence | Changing the journal after GitHub collection made the assessment unavailable. A different owner with the same operations and row count, a missing claim, and a conflicting saved result returned an evidence mismatch and kept the alias held. |

The PostgreSQL rows represent a synthetic scenario. The archived artifacts
were verified as published, and their result does not establish that a
production writer stopped, that production requests drained, or that a
hosted publisher can take over. The report exposes aggregate counts and the
configured fixture alias. Envelope bytes, owner IDs, and journal contents
remain inside the rehearsal.

Each rehearsal reads GitHub once. The fault checks reuse that sealed export
to stay within the anonymous request budget.
[GitHub REST API rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)

```text
npm run test:local:archived-receipt-journal
npm run test:local:release-receipt-cutover
npm run test:tooling:release-receipts
```

The archived-journal suite passed five checks across three top-level cases.
The existing split-store assessment passed three integration cases.
Receipt conformance passed 133 Node checks and six Python checks.

## Next step

Inventory the effective production writer grants and outstanding work in the
same read-only assessment window. Include workflow reruns, manual and
external writers, and queued or started entries. Record unknown grants and
unmatched work as holds before proposing any change to hosted admission.
