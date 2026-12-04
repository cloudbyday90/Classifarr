# Shared release receipt custody outcome

The December 4, 2026 rehearsal qualified a single enrolled alias in disposable
SQLite. Two independent Node processes contended for the same release using
different wire versions. Exactly one process reached the synthetic effect.
Both used the existing signed receipt verifiers with independent Ed25519 pins.
[Shared custody design](classifarr-release-receipt-shared-custody-design.md)

| Check | Observed result |
| --- | --- |
| Identity and replay | Equivalent v1 and v2 claims competed for one custody key. Exact same-version replay returned the stored state. A different attempt, source revision or signed start did not acquire it. Adjacent release IDs stayed distinct, and a verified receipt at the unsigned 64-bit maximum remained spent. |
| Legacy import | A terminal claim required the original signed attempt and matching result hash. An active claim held the target even with a confirmed signed result. Original receipts and claim rows were preserved. |
| Missing evidence | Unowned receipts, wrong-target links and excess retained rows kept the scope held. Missing trust, a mismatched owner, duplicate trust and an unqualified reconciliation also kept it held. |
| Failure and rollback | An injected database error during import rolled back both the new custody rows and the fence. Successful activation fenced old admission on a fresh connection, including after the new path settled. |
| Process loss | Exits after the durable hold, durable start, synthetic effect and settlement survived reopening. In each case replay issued zero additional effects. A signed unconfirmed result retained its exact bytes while leaving the target held. A result from another attempt prefix did not settle. |

Astra identified the need to account for receipts outside the legacy claim
scan and retain signed unconfirmed results. The rehearsal checks both and
keeps the original version-specific bytes separate from custody identity.
SQLite's serialized writes support the tested local fence. W3C provenance
and version guidance supports retaining the original signed envelope.
[SQLite isolation](https://www.sqlite.org/isolation.html) ·
[W3C Data on the Web Best Practices](https://www.w3.org/TR/dwbp/)

```text
npm run test:tooling:release-receipts
```

The command passed 103 Node tests, including 23 shared custody checks, and six
Python conformance tests on Windows. The rehearsal used synthetic signatures
and a stub effect. Its evidence covers SQLite on one host.

## PostgreSQL follow-up

The PostgreSQL rehearsal extends this boundary to two pinned aliases with
authenticated inventory assignment and a disposable standby promotion.
[PostgreSQL custody outcome](classifarr-release-receipt-postgres-custody-outcome.md)
