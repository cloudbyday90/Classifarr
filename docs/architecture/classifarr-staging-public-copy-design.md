# Classifarr staging-to-public copy design

Official sources were reviewed December 2, 2026. A multi-platform index
binds child manifests by digest. BuildKit can include attestation manifests
in that index. OCI 1.1 referrers are discovered separately by subject
digest. A byte-identical index does not establish referrer availability or
that a signed statement names the destination repository.
[Docker attestation storage](https://docs.docker.com/build/metadata/attestations/attestation-storage/) ·
[OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/?v=v1.1.1)

| Approach | Benefit | Cost |
| --- | --- | --- |
| Rebuild or reserialize for public publication | Uses familiar build tooling. | Can change the digests covered by release evidence. |
| Copy only the index graph | Preserves embedded BuildKit evidence when bytes are exact. | Leaves external referrers and a destination-specific signed subject unproven. |
| Copy by digest with recursive referrers and independent readback | Covers both storage paths and checks the destination before publishing its version tag. | Requires compatible registries, pinned tooling, and separate signature verification. |

Qualify the third approach with an attested ORAS 1.4.0 archive and two
disposable Distribution 3.1.2 registries. ORAS recursive copying and explicit
referrer mode selection are preview interfaces. Start with a synthetic
OCI layout containing AMD64 and ARM64 manifests, local layers, embedded
BuildKit-style in-toto statements, and a signed external referrer. Copy the
exact staged digest into a reserved scratch tag on the destination. Check the
source and destination independently over the Distribution API. Read and
hash index, manifests, configs, layers, and referrers. Check child attestation
subjects and require the expected referrer set. Distribution 3.1.2 returned
404 on the native OCI Referrers API. Select the OCI 1.1 referrers-tag
compatibility mode explicitly for both local registries. A missing or
inexact compatibility index cannot prove the required referrer set.
[ORAS copy reference](https://oras.land/docs/commands/oras_cp/) ·
[ORAS release and verification](https://github.com/oras-project/oras/releases/tag/v1.4.0) ·
[Distribution release](https://github.com/distribution/distribution/releases/tag/v3.1.2)

Qualify the external source signature as preserved evidence. After destination
readback, sign the versioned copy statement with a distinct fixture key. It
binds the two repository names and the exact index digest. Verify both claims
before a synthetic version tag can be written. Recheck that tag immediately
before publication and refuse a different digest. An existing matching tag
requires complete verification. A partial copy can leave scratch objects.
The rehearsal uses one writer and fresh disposable repositories. Existing
hosted admission, ancestry, and signature requirements still apply.
W3C PROV distinguishes the original build, a derived copy, and the agent
making a claim about each. The synthetic signature demonstrates that
binding locally. The hosted verifier must verify the destination-named
GitHub attestation and fetch its bundle from the OCI registry to demonstrate
registry-local availability.
[W3C PROV data model](https://www.w3.org/TR/prov-dm/) ·
[GitHub CLI attestation verification](https://cli.github.com/manual/gh_attestation_verify) ·
[Staged copy attestation design](classifarr-staged-copy-attestation-v1.md)
