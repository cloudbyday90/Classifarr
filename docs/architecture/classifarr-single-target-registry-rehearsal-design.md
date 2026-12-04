# Single-target OCI registry rehearsal design

Reviewed December 4, 2026 for [PR #602](https://github.com/cloudbyday90/Classifarr/pull/602).
Use the existing single-target worker with two disposable Distribution
containers, independently enrolled sources, and separate loopback clients.

## Recommendation

1. Pin each client to one generated loopback origin, fixture repository and
   exact references. Seed dependencies using ORAS so the version and proof
   writes under test still have to occur. Check uploaded and retrieved
   bytes against the enrolled manifests, including the attestation subject.
   [Docker loopback publishing](https://docs.docker.com/engine/network/port-publishing)
   [OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/)
2. Separate recorded requests from verified artifact custody. Resolve the
   synthetic provider record using an independently pinned source, build
   attempt and artifact ID. Check its transport digest separately from OCI
   and provenance digests. Persist verified bytes before any permit and
   reverify those bytes when they are reused.
   [GitHub Actions artifact records](https://docs.github.com/en/rest/actions/artifacts)
   [W3C PROV Data Model](https://www.w3.org/TR/prov-dm/)
3. Discard the acknowledgement only after Distribution returns success
   for the exact write. Independently fetch and hash the persisted manifest.
   Exercise a fresh worker process against the original journal and confirm
   that the held effect stays held while the other repository can proceed.
   [HTTP communication failure and idempotence](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2)

| Approach | Benefit | Cost |
| --- | --- | --- |
| Pinned Distribution and ORAS fixtures | Exercises actual HTTP writes and digest readback with disposable data | Requires Docker and the pinned local tool |
| Verified local bundle kept across publisher pause | The source can expire after staging | Adds storage and requires revalidating bytes before dispatch |
| Hold after losing the worker acknowledgement | Prevents a repeat or inferred success after an uncertain write | Requires reconciliation to recover the affected target |

This rehearsal verifies the attestation manifest by digest. The configured
registry may require an additional referrer-index update for discovery.
That update has its own effect and requires separate qualification.
