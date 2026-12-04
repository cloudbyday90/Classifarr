# Single-target OCI registry rehearsal outcome

The December 4, 2026 run used the same publisher worker with two pinned,
disposable OCI Distribution 3.1.2 containers. Each accepted its own
signed producer request. ORAS seeded the image graphs by digest and the
attestation's dependency blobs, leaving the version, proof manifest, and
`latest` references under test absent.
[Design and tradeoffs](classifarr-single-target-registry-rehearsal-design.md)

| Check | Observed result |
| --- | --- |
| Target authority | Swapping either destination caused zero staging or registry calls. |
| Exact manifest storage | Both registries returned the exact version and attestation bytes. The proof manifest bound the expected image subject. |
| Lost acknowledgement | Distribution accepted the first `latest` PUT. The test discarded its acknowledgement before the worker received it and independently verified the saved alias. A fresh process retained the hold and produced no receipt or second PUT. The other registry settled normally. |
| Durable staged bytes | A paused request was recorded first, then its verified bundle was committed with a separate SQLite witness. It resumed after restart with the upstream artifact expired. Exact replay produced one total write. |
| Custody gaps | Wrong repository and run, missing or corrupt transport, incomplete OCI bytes, and changed local bytes earned no permit. A stale artifact snapshot could not reopen with the current witness. The affected request kept its bounded reason. |

The provider in the custody tests was a local stub. Its locator, workflow run
and archive digest remained in private custody. The HTTP rehearsal verified
attestations by manifest digest. Referrer discovery, hosted credentials
and provider behavior beyond the pinned Distribution build remain open.

The receipt gate passed 152 Node and six Python checks. One single-target
Distribution integration and nine existing staging-copy integrations passed.

```text
npm run test:local:single-target-registry
npm run test:local:release-staging-copy
npm run test:tooling:release-receipts
```

## Next step

Qualify OCI referrer discovery separately. Verify native discovery where
available and require a separately authorized, verified index update for
registries that use the compatibility tag. Prove that a lost index-write
acknowledgement leaves promotion blocked.
[OCI referrer publication outcome](classifarr-oci-referrer-publication-outcome.md)
