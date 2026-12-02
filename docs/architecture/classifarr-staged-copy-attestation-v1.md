# Classifarr staged copy attestation v1

Sources reviewed December 2, 2026 distinguish evidence about a build from
evidence about a copy. SLSA build provenance identifies the builder and the
process that produced the original artifact. A staged copy preserves the
digest and moves that artifact to another repository. W3C PROV distinguishes
the artifact, the activity, and the agent responsible for that activity.
Keep the original build evidence and record the copy as a separate claim.
[SLSA build provenance](https://slsa.dev/spec/v1.2/build-provenance) ·
[SLSA provenance distribution](https://slsa.dev/spec/v1.2/distributing-provenance) ·
[W3C PROV data model](https://www.w3.org/TR/prov-dm/)

| Approach | Benefit | Cost |
| --- | --- | --- |
| Retain the original build attestation alone | Preserves the existing builder identity. | Leaves the destination and copying workflow unproven. |
| Sign a destination-named copy attestation | Binds the source and destination to the same digest and identifies the copy signer. | Requires a second attestation and a destination registry read. |
| Reissue build provenance during the copy | Uses the default GitHub action mode. | Attributes a build claim to a workflow that only copied bytes. |

Use a separate copy attestation. The predicate type is the absolute URL of
this versioned specification in the Classifarr repository. The in-toto v1
statement has one subject with `name` equal to the exact destination
repository and `digest.sha256` equal to the 64 lowercase hexadecimal digits
of the copied index. The predicate has one field, `source`. It contains the
source repository's exact `name` and a `digest` object whose only key is
`sha256`. Its value must equal the subject's SHA-256. Expected names and the
digest come from independent copy inputs and readback. Names are fully
qualified and contain no tag or digest. Two aliases for the same Docker Hub
package cannot form a source and destination pair.
[in-toto Statement v1](https://github.com/in-toto/attestation/blob/main/spec/v1/statement.md) ·
[in-toto predicate types](https://github.com/in-toto/attestation/blob/main/spec/v1/predicate.md)

Copy the index by digest with the original referrers. Read and verify the
destination graph, including its platform images and original evidence,
before issuing the copy claim. A verifier reads the new bundle from the
destination and requires the exact repository, workflow, revision, ref,
run, and attempt from the same verified signing certificate. It checks the
signed destination and source in the same statement. Successful copy
verification reports a distinct result from build verification.
[OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/) ·
[ORAS copy reference](https://oras.land/docs/commands/oras_cp/) ·
[GitHub CLI verification](https://cli.github.com/manual/gh_attestation_verify)

The local qualification uses the disposable registry pair and separate
fixture keys for the original build statement and destination copy
statement. It signs after reading the destination graph and preserved build
proof, then reads the signed copy statement back from the destination. The
GitHub CLI output checks use synthetic data for the new predicate. A hosted
rehearsal requires an isolated package, a writer with
confirmed package access, a GitHub Actions OIDC signer, and an independent
registry readback. GitHub's `actions/attest` supports a custom predicate and
can attach it to an exact OCI digest. A dedicated job can keep package
write access and OIDC permission within the signing workflow. Confirm the
effective package grant before enabling that workflow. Disable optional
artifact storage records for the rehearsal to avoid a separate write grant.
A tag inside the production package shares the package's write authority.
[GitHub custom attestations](https://github.com/actions/attest#custom-attestation) ·
[GitHub OIDC claims](https://docs.github.com/en/actions/reference/security/oidc) ·
[GitHub package access](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility)
