# OCI referrer publication design

Reviewed December 4, 2026 for [PR #602](https://github.com/cloudbyday90/Classifarr/pull/602).
Add discovery checks to the disabled single-target publisher for explicitly
enrolled disposable registries. Publication by digest and discovery are
separate observations.

## Recommendation

1. Bind each enrolled destination to its reviewed discovery mode. Try the
   subject's native referrers endpoint first. A complete response is
   authoritative, including an empty index. Consider the compatibility tag
   after an HTTP 404. Refuse filtered, paginated or inexact results in this
   bounded rehearsal. [OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/)
2. Authorize a compatibility index update as its own signed local effect.
   Pin the image subject, attestation, exact index digest and expected prior
   tag digest or absence. Preserve existing descriptors and reject ambiguous
   entries. Require a durable permit before PUT and exact index readback
   before settlement. [OCI referrers and the compatibility tag](https://oras.land/docs/concepts/reftypes/)
3. Require a same-build compatibility receipt before alias promotion on a
   tag-based destination. Check fresh discovery for the exact attestation
   descriptor in either mode. Keep ambiguous writes held even if another
   client can already discover the attestation. Record the discovery
   activity separately from the artifact itself. [W3C PROV Data Model](https://www.w3.org/TR/prov-dm/)

| Approach | Benefit | Cost |
| --- | --- | --- |
| Native discovery | Exposes the exact proof without a client-written index | Depends on complete, unfiltered registry discovery |
| Per-subject compatibility permit | Preserves existing descriptors and accounts for the extra registry effect | A lost reply holds promotion until reconciliation |
| Exact prior digest and single local writer | Detects observed tag drift before dispatch | Does not fence external writers or supply a provider-side compare-and-set |

Alias enrollments require an explicit mode shared by every operation in
their repository. The earlier manifest-only tests opt into that narrower
rehearsal explicitly. The internal signed request is specific to the local
worker. The producer-facing draft and release-receipt formats keep their
existing scope.
