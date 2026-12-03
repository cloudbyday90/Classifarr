# Classifarr GHCR published fixture readback design

GitHub's post-run settings show the fixture is private and linked to
`cloudbyday90/classifarr-release-rehearsal`. Inheritance is off, and that
repository remains the sole Actions entry with `Write`. GitHub manages
source linking and explicit Actions grants separately. The full rehearsal
reader stopped at the unlinked-package check before reading the manifest.
[Package linkage and access](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility#about-inheritance-of-access-permissions) ·
[Hosted qualification outcome](classifarr-ghcr-hosted-qualification-outcome.md)

| Approach | Benefit | Cost |
| --- | --- | --- |
| Repeat the full rehearsal | Can exercise both jobs from the beginning. | Can publish another image and requires resolving the writer's link policy first. |
| Use an independent read-only workflow | Verifies the existing image with a fresh job token and the exact observed link. | Leaves reader upload denial and full qualification pending. |

Use one manual readback job. Pin the writer's fixture package `17532693`,
tag `run-47004470272-1`, and manifest digest in the checked-in script. Require
the exact GitHub signer identity and `packages: read`. Verify the package's
private visibility, owner, name, and its exact reported signer link. The
settings screenshot supplies the separate inheritance and grant observation.
The reader authenticates manifest GETs by tag and by digest, checks the
digest header and hash of each response, and verifies anonymous denial.
[GitHub package metadata API](https://docs.github.com/en/rest/packages/packages#get-a-package-for-the-authenticated-user) ·
[OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/) ·
[W3C PROV data model](https://www.w3.org/TR/prov-dm/)

Enforce GET-only requests in the readback script and give the job read-only
permissions. The full rehearsal workflow stays manually disabled and keeps
its unlinked-package policy. Keep the readback evidence separate from the
original writer and the full rehearsal decision.
