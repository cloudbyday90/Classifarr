# Provider-neutral release receipt v2 outcome

December 4, 2026 Eastern. The offline reader selects a verifier by the
signed schema and requires every phase to pass with caller-pinned trust.
The new v2 signature and operation-ID domains are separate. The v1 wire
codec and fixture bytes are unchanged. Both Node versions use the same
phase and observation rules.
[Wire design and alternatives](classifarr-release-receipt-v2-design.md)

## Verified behavior

| Case | Result |
| --- | --- |
| Exact publisher and release identity | Adjacent values above JavaScript's safe integer range, equal IDs in different instances, and differently composed Unicode IDs have distinct operation hashes. |
| Pinned scope | An otherwise valid signature fails outside the enrolled issuer, instance, repository, target, or purpose. A future result fails independently of valid earlier phases. |
| Canonical bytes | Escaped duplicate names, invalid UTF-8, lone surrogates, numeric IDs, extra fields and alternate spacing are refused. |
| Version and chain | Unknown schemas, mixed versions, a signature over another domain, an orphan phase, a broken predecessor and a changed attempt are refused. V1 keeps its original operation ID, hashes and verdict. |
| Observations | The corpus checks a measured transition, a missing count, an unresolved write, and an unchanged digest. |

Astra reviewed the boundary. The design requires provider adapters to
extract numeric tokens losslessly before parsing or refuse them. The
independent Python verifier enforces the maximum phase count on both its
direct and versioned verification paths.

The v2 corpus pins the exact envelope bytes, public key fingerprint and
operation IDs. Its SHA-256 is
`cf3e7778f44ead5e45b1cfe7a3fe0b28d4a660a9bbb9b2c86a07d756e905266a`.
Synthetic keys and hosts keep verification offline. The fixtures carry
no production publisher or enrollment information.
[Golden corpus](../../scripts/fixtures/classifarr-release-receipt-v2.json)

With Node 24, Python 3, and an Ed25519-capable OpenSSL on `PATH`, run the
local developer acceptance command from the repository root.

```text
npm run test:tooling:release-receipts
```

The command passed 80 Node tests and six Python tests, including the
original v1 corpus. This qualifies the wire and reader only. Publisher
activation and shared journal admission require separate evidence.

## Next recommended item

Define how independently pinned instance and registry identities map v1
and v2 operations to one custody record. Then rehearse the mapping with
a disposable journal, including concurrent contenders, held or uncertain
records, restart and rollback. Ambiguous equivalence must leave the scope
held. [Compatibility decision](../operations/release-promotion-evidence.md)
