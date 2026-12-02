# Classifarr registry-local bundle design

Official sources were reviewed December 2, 2026. By default, GitHub CLI
looks up attestations through GitHub's API. The `--bundle-from-oci` option
retrieves them from the referenced OCI registry. A successful default
lookup can establish build provenance while leaving destination registry
availability unresolved. GitHub recommends pinning the signer workflow
and provides flags for the source revision, ref and approved runner type.
[GitHub CLI verification](https://cli.github.com/manual/gh_attestation_verify) ·
[GitHub artifact attestation guidance](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations)

| Approach | Benefit | Cost |
| --- | --- | --- |
| Verify with the default GitHub lookup | Reuses the existing release provenance check. | Leaves OCI bundle availability unresolved. |
| Verify the registry-local bundle and exact signed subject | Proves the bundle was read from the named repository and binds the signature to the intended name and digest. | Requires registry referrer support and an additional read, and qualifies only the provider exercised. |
| Use the loopback fixture signature | Runs offline and supports deliberate failure cases. | Leaves the provider's bundle delivery and GitHub signer unverified. |

Qualify the second approach on the existing public Nirmata provenance demo.
Pin the image digest, source repository and its numeric identity, source
revision and ref, the reusable signing workflow and its revision and ref,
and the run attempt.
Establish those expectations from publisher metadata and the recorded
workflow run. The demo is outside Classifarr's publication path and already
has attested and unattested images. The qualification reads both.
[Demo package](https://github.com/nirmata/demo-attestations-kyverno/pkgs/container/demo-github-attestations-sbom) ·
[Publisher workflow run](https://github.com/nirmata/demo-attestations-kyverno/actions/runs/31570029854)

Invoke the existing bounded command runner with a digest-only OCI URI,
explicit GitHub-hosted signer policy, SLSA v1 predicate, registry-local
retrieval, and JSON output. Require the exact container repository name
and SHA-256 digest in the same verified in-toto subject. GitHub CLI 2.95.0
uses a prefix for the signer workflow filter. Require the complete
workflow URI and ref in the same verified certificate so a similarly
named workflow at the same commit cannot satisfy the policy. Use the
certificate's source repository ID as a second identity check because
repository names can change or be reused. Never derive the expected policy
from the returned verification result. Retain a small outcome without raw
bundles, command output, or credentials. W3C PROV's distinction between
provenance and its attribution informs the separate checks for content,
publisher and evidence source.
[in-toto Statement v1](https://github.com/in-toto/attestation/blob/main/spec/v1/statement.md) ·
[GitHub CLI 2.95.0 signer policy](https://github.com/cli/cli/blob/v2.95.0/pkg/cmd/attestation/verify/policy.go) ·
[W3C PROV data model](https://www.w3.org/TR/prov-dm/)

The validator covers a single named subject per statement and a bounded
number of returned records. The existing production release gate stays on
its current verification path while registry-local behavior is qualified.
This work performs no registry writes, publishes no attestations, and creates
no release. Docker Hub and the post-copy Classifarr destination still require
separate provider-specific evidence.
