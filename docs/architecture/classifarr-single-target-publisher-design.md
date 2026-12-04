# Classifarr single-target publisher design

Reviewed December 4, 2026 for [PR #602](https://github.com/cloudbyday90/Classifarr/pull/602).
The local rehearsal uses independently signed requests for two disposable
repositories. Each request authorizes one version tag, one attestation
manifest, or one `latest` update at its exact enrolled destination.

## Recommended stack

1. Sign the draft v1 request in a domain separate from publication receipts.
   Pin the producer key, repository, workflow, ref, subject, artifact and
   destination independently. A matching structure establishes shape.
   Signature verification and enrollment establish authority.
   [JSON Schema Draft 2020-12](https://json-schema.org/draft/2020-12/)
   [GitHub Actions OIDC claims](https://docs.github.com/en/actions/reference/security/oidc)
2. Resolve one prebound registry adapter from the enrollment. Verify the
   staged OCI graph and the original signed build proof, then address the
   enrolled reference. An attestation has its own manifest digest and a
   separate OCI subject digest. An alias uses the enrolled prior digest
   and checks the version and attestation at that destination. Require
   settled predecessor receipts for the same source, attempt, graph,
   tag object, and destination before checking the registry again.
   [OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/)
3. Serialize effects per registry repository. Keep durable intent when a
   writer acquires the permit. Record one digest-bound receipt and settle
   in the same transaction after independent byte readback. Return the
   same receipt on replay and hold ambiguous writes for review.
   [W3C PROV Data Model](https://www.w3.org/TR/prov-dm/)
4. Reuse the attached SQLite witness for the local rehearsal. Open paused,
   verify matching custody heads, and treat a lost or diverging store as
   unavailable. Restart does not clear an outstanding permit.
   [SQLite attached database transactions](https://www.sqlite.org/lang_attach.html)

| Approach | Benefit | Cost |
| --- | --- | --- |
| One target per signed request | The other registry never inherits write authority | Two-registry work requires two separately authorized effects |
| Stable effect ID plus exact saved request | Reruns cannot replace a version or obtain another permit for the same release | A conflicting build requires review |
| SQLite witness and disposable registry adapters | Exercises restart and ownership without hosted credentials | A joint store-and-witness rollback and provider behaviour need separate qualification |

The draft is exercised as a signed local subset. Synthetic endpoints and
independently pinned provenance are required. The local job receipt carries
the approved source, subject, target, request hash, and observed digest.
The request ID binds the source, subject, attempt, operation and destination.
A separate effect ID reserves the version reference, attestation manifest
digest, or release-and-alias pair across attempts.
Existing release-receipt formats still govern published evidence.
