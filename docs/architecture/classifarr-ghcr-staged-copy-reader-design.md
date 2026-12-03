# Classifarr GHCR staged copy reader design

The private GHCR fixture has verified readback and reader upload denial.
It can serve as a destination. Its existing scratch image has no recorded
build-time attestation. The public Nirmata demo verifies against its pinned
build run and exposes both attestation referrers through the OCI 1.1 tag
scheme. Redistribution terms for its image have not been established.
[Private fixture evidence](classifarr-ghcr-upload-denial-outcome.md) ·
[Read-only demo evidence](classifarr-registry-local-bundle-outcome.md)

| Approach | Benefit | Limit |
| --- | --- | --- |
| Verify only the new copy claim | One registry verification | Leaves delivery of the original build proof unverified |
| Fetch both bundles from the destination | Proves the original build record survived and verifies the destination copy claim | Requires both predicates and two pinned signing identities |
| Publish the previously used public demo into the fixture | Uses an already attested image | Requires verified redistribution terms |
| Build an owner-controlled scratch source | Gives the rehearsal a small artifact with known origin and build-time evidence | Requires a separately qualified source workflow and package |

Verify both bundles from the destination by digest. The build statement
keeps the original source name and builder certificate. The copy statement
binds the same digest to the destination and includes the exact source in
its versioned predicate. Both checks use registry-local retrieval and
independently pinned expected policies. Missing evidence at the destination
fails the check even if the original still verifies at the source. This
follows W3C PROV's separation of the artifact, activity, and agent.
[Copy predicate v1](classifarr-staged-copy-attestation-v1.md) ·
[in-toto Statement v1](https://github.com/in-toto/attestation/blob/main/spec/v1/statement.md) ·
[GitHub CLI verification](https://cli.github.com/manual/gh_attestation_verify) ·
[W3C PROV data model](https://www.w3.org/TR/prov-dm/)

The reader template lives outside `.github/workflows` and requires an
explicit signer repository opt-in. It admits the exact signer, destination
fixture, and reviewed first writer attempt. Give
the separate job `contents: read` and `packages: read` and use a disposable
credential directory. Require a checked-in policy with the original build
identity and expected copy identity before contacting the provider. The
writer and the reviewed policy are prerequisites for later hosted use.
[GitHub CLI OCI client](https://github.com/cli/cli/blob/v2.95.0/pkg/cmd/attestation/artifact/oci/client.go) ·
[GitHub Actions secure use](https://docs.github.com/en/actions/reference/security/secure-use) ·
[GitHub Actions OIDC claims](https://docs.github.com/en/actions/reference/security/oidc)

The future checked-in `staged-copy-admission.json` uses the
`classifarr.ghcr-staged-copy.v1` schema. It contains the full original `build`
verification policy, plus the exact `writerRevision` and `writerRunId`.
The reader derives the destination, copy signer, and first writer attempt
from its own fixed policy. The template has no dispatch inputs for these
values.

The reader checks privacy against the existing marker and reports only the
two-proof result. The later writer still needs to verify the candidate's
full destination graph and tag before it signs.

For hosted qualification, build and attest an owner-controlled source, pin
its digest, refresh both package grant observations, and copy its OCI graph
and referrers into the exact private fixture. Verify the graph before
signing the custom destination claim. Keep tool binaries and Actions
dependencies pinned. Use a separate credential for the reader. A public
signer uses public Sigstore, so the synthetic signing metadata can be
public while the package stays private. Treat that disclosure separately
from the package access decision.
[OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/) ·
[ORAS copy](https://oras.land/docs/commands/oras_cp/) ·
[GitHub custom attestations](https://github.com/actions/attest) ·
[GitHub artifact attestations](https://docs.github.com/en/actions/concepts/security/artifact-attestations)
