# Classifarr GHCR unlinked fixture design

The private fixture uses an explicit package-only Actions `Write` grant for
the dedicated signer. The grant validator requires the package to have no
linked source repository and no inherited access. GitHub documents
`org.opencontainers.image.source` as a way to link a GHCR package to a
repository. Docker Buildx can also add this label from Git metadata. Those
inputs would make the intended unlinked-package check ambiguous after a push.
[GitHub package linking](https://docs.github.com/en/packages/learn-github-packages/connecting-a-repository-to-a-package) ·
[Buildx Git metadata](https://docs.docker.com/build/building/variables/) ·
[OCI image annotations](https://specs.opencontainers.org/image-spec/annotations/)

| Approach | Benefit | Cost |
| --- | --- | --- |
| Leave the source label on the synthetic image | Carries the source URL in the image config. | It can link the package to the signer and introduce inherited grants. |
| Omit the source label and disable Buildx Git labels | Keeps the synthetic image independent of repository access settings in the build. | Requires checking source identity in the workflow evidence. |
| Link the package intentionally | Uses GitHub's linked-repository access controls. | Changes the reviewed grant model and requires qualifying the inherited access separately. |

Omit the explicit label and set `BUILDX_GIT_LABELS` to `0` for the fixture
writer. Keep repository, commit, run and digest in the review and run evidence.
W3C PROV treats provenance about a publication as separate from the policy
granting access to the resulting artifact. The production image metadata and
the later copy-attestation design retain their own requirements.
[W3C PROV data model](https://www.w3.org/TR/prov-dm/) ·
[Staged copy attestation](classifarr-staged-copy-attestation-v1.md)

After the explicit fixture grant and production exclusion are verified, check
the exact workflow tree before dispatch. After the synthetic push, review
the package identity, private visibility, source link, inheritance and Actions
roles again. GitHub may apply its own linking rules at publication, so the
local image check only proves which metadata the build supplied.
[GitHub Actions package access](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility#ensuring-workflow-access-to-your-package) ·
[Signer source verification](classifarr-ghcr-signer-source-design.md)
