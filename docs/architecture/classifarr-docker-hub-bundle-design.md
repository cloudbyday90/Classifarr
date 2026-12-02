# Classifarr Docker Hub bundle design

Sources reviewed December 2, 2026 describe image provenance and registry
delivery as separate checks. GitHub CLI's `--bundle-from-oci` fetches the
bundle from the referenced registry. The OCI distribution spec defines
referrers and a registry-side tag schema when the referrers API is absent.
W3C PROV distinguishes an artifact from its attribution. For this rehearsal,
record the artifact digest, the signed publisher identity, and the bundle's
registry location as distinct facts.
[GitHub CLI verification](https://cli.github.com/manual/gh_attestation_verify) ·
[OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/?v=v1.1.1) ·
[W3C PROV data model](https://www.w3.org/TR/prov-dm/)

The `actions/attest` action recommends `docker.io` for new Docker Hub
subjects. GitHub's Docker publishing example uses `index.docker.io`. Both
spellings occur in signed statements. Use `docker.io` for new Classifarr
Docker Hub evidence. When qualifying existing evidence, independently pin
the exact spelling used by its publisher.
[Attestation action guidance](https://github.com/actions/attest#container-image) ·
[GitHub Docker publishing example](https://docs.github.com/en/actions/tutorials/publish-packages/publish-docker-images)

| Approach | Benefit | Cost |
| --- | --- | --- |
| Verify existing public bundles with exact signed names | Qualifies Docker Hub reads for both spellings with no registry writes. | Depends on the publisher retaining the pinned images and bundles. |
| Canonicalize signed Docker Hub names | A single policy spelling would cover both expressions. | A caller could accept a signature for a name it did not pin. |
| Publish a dedicated staged-copy fixture | Can qualify Classifarr's destination signing, package permissions, and copy workflow. | Requires an isolated hosted target, scoped write access, and an approved signing workflow. |

Use the first approach. Extend the existing verifier's hostname allowlist
to admit `docker.io` and `index.docker.io` alongside `ghcr.io`. Retain the
fully qualified name as supplied. Match the name and digest in the same
verified in-toto subject and the exact signer and run in its certificate.
The transport endpoint `registry-1.docker.io` and unqualified names are
outside this policy. Requests are digest-only, bounded, and read-only.
Run the remote qualification on demand with developer tooling.
[in-toto Statement v1](https://github.com/in-toto/attestation/blob/main/spec/v1/statement.md) ·
[Existing verifier design](classifarr-registry-local-bundle-design.md)

Use existing Screenly and Stalwart bundles with independent repository,
workflow, and run metadata. For the negative control, read the same
Stalwart digest through `docker.io` and require the application to reject
the verified `index.docker.io` subject. Staged Classifarr destination evidence
and release admission each need their own qualification.
[Screenly run](https://github.com/Screenly/Anthias/actions/runs/46847658426/attempts/1) ·
[Stalwart run](https://github.com/stalwartlabs/stalwart/actions/runs/46368934775/attempts/1)
