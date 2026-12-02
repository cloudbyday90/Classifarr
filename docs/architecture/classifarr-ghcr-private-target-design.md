# Classifarr GHCR private target design

The dedicated signer repository identifies the Actions jobs. The fixture
package identifies the resource those jobs may exercise. Keep the signer
repository, GitHub repository ID, maintainer, and workflow checks fixed.
Designate one existing fixture package in the checked-in grant observation.
Require the observation to name the matching package settings page, record
private visibility, confirm an unlinked package and the signer's explicit
package `Write` role, and pin a baseline manifest digest. Production grant
evidence still binds the workflow bytes and expires after one hour. Treat the
GitHub settings review and live
registry readback as separate evidence, following W3C PROV's distinction
between an actor, an activity, and its evidence.
[GitHub package access and visibility](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility) ·
[W3C PROV data model](https://www.w3.org/TR/prov-dm/)

| Approach | Benefit | Cost |
| --- | --- | --- |
| Reuse the public bootstrap fixture | The synthetic baseline already exists. | Anonymous reads are allowed. GitHub does not support making a public package private again. |
| Pin a separately designated private fixture | Allows a distinct resource while keeping the signer identity and the production grant check fixed. | Requires a provider-verified private baseline, an exact package grant review, and fresh evidence before testing. |
| Provision through an approved GitHub organization with private-only creation | Allows the organization to enforce private creation for its members. | Requires an approved organization and a new review of the package owner, inheritance, and Actions grants. |

Use the second approach. The local template accepts only the same owner's
GHCR packages under `classifarr-release-rehearsal-fixture-`, with a canonical
suffix. The checked-in observation selects exactly one of those names.
The writer gets that target only after the authenticated baseline read and
an explicit anonymous denial. The writer output binds the package and digest
to the run, and the reader independently verifies the selected package and
reads by tag and digest. Token scopes, manifest requests, and the reader's
empty-upload denial probe use the same package. If a reader unexpectedly opens
a session, cancellation remains scoped to that package and session.
[GitHub Packages workflow authentication](https://docs.github.com/en/packages/managing-github-packages-using-github-actions-workflows/publishing-and-installing-a-package-with-github-actions) ·
[OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/)

Before a hosted rehearsal, confirm the target is private in settings and
review its effective Actions grant. Confirm the synthetic baseline by digest
with an authenticated read and an anonymous denial. Refresh the separate
production grant review against the deployed workflow bytes. For another
owner, review that exact namespace and its signer access before adding it.
Once the hosted writer and reader qualify, evaluate destination-bound copy
signing with the existing attestation contract.
[Staged copy attestation](classifarr-staged-copy-attestation-v1.md)
