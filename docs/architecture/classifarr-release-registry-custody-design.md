# Classifarr release registry custody design

Official documentation was reviewed December 2, 2026. Docker Hub's Image Push
permission applies to a repository, and Tag Admin can delete its tags. GitHub
Container Registry grants Write and Admin at package scope. The reviewed
permissions provide no way to grant public version writes while denying writes
to the mutable `latest` tag on the same repository or package. Docker Hub can
make selected tags immutable. That protects selected versions while `latest`
still requires a mutable write path.
[Docker scopes](https://docs.docker.com/security/access-tokens/reference/) ·
[Docker tag immutability](https://docs.docker.com/docker-hub/repos/manage/hub-images/immutable-tags/) ·
[GitHub package permissions](https://docs.github.com/en/packages/learn-github-packages/about-permissions-for-github-packages)

| In-repository path | Current effect and authority |
| --- | --- |
| CI `promote-published-latest` and manual dispatch of `promote-published-release-image.yml` | Both reach `promote-release-images.mjs --write`. It copies the verified digest to `latest` in both registries. The job has Hub login and GHCR package write access. |
| CI `docker-release` | Publishes version tags and registry attestations to the same public targets. The metadata action disables automatic `latest` generation. Its repository and package credentials still have the authority used to push manifests. |
| CI `cleanup-old-releases` and `cleanup-old-releases-manual` | Both use the Hub publishing secret for the tag API. Their shell filters exclude `latest`. Token grants and any other uses of those credentials need separate verification. |
| Maintainer CLI `promote-release-images.mjs --write` | Uses the local Docker credential context when deliberately invoked. The default verifies without writing. Registry-held authority depends on the logged-in identity. |
| Trusted-main Docker Hub pull action | Requests the separately named pull token. Source checks constrain its use. Provider evidence must verify its actual scope. |
| Image retirement assessment and published image verifiers | Read registry metadata or pull a digest and write local evidence. They have no registry mutation command. |

[CI jobs](../../.github/workflows/ci.yml) ·
[Promotion workflow](../../.github/workflows/promote-published-release-image.yml) ·
[Promotion command](../../scripts/promote-release-images.mjs) ·
[Registry writes](../../scripts/lib/releaseImagePromotion.mjs) ·
[Pull contract](../../server/src/scripts/dockerHubPullWorkflowContract.mjs)

| Option | Benefit | Cost |
| --- | --- | --- |
| Move promotion alone behind a publisher | Small change and narrower promotion runner access. | Version and cleanup credentials would still be outside the journal. |
| Publish through a single custodian for both public targets | Can enforce fixed version and alias operations and account for public dispatches. | Requires a shared store, isolated credentials, and a verified cutover of all public writers. |
| Build to staging, then publish through the public custodian | Keeps public write authority out of build jobs. | Adds copy and attestation verification across namespaces, with digest preservation and availability checks. |

Prefer staging builds with public writes owned by a dedicated publisher.
Qualify version and alias operations separately, and broker or retire cleanup
after reviewing its permissions. First inventory provider-side grants,
inherited GitHub package access, other workflows and historical refs, and
maintainer or break-glass credentials. The source inventory cannot establish
those grants or the status of an old outstanding write. Use GitHub workload
identity for admission to the service with exact repository and workflow
claims and a service-specific audience. Keep registry credentials in the
publisher with separate read and write privileges. Use W3C PROV's distinction
between the initiating agent, write activity, and observed receipt when
recording custody evidence.
[GitHub package access control](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility) ·
[GitHub OpenID Connect reference](https://docs.github.com/en/actions/reference/security/oidc) ·
[W3C PROV data model](https://www.w3.org/TR/prov-dm/)

The local slice exercises the registry request with the existing journal and
atomic enrollment fixture. Fix the repository and verified HTTPS origin in
the transport configuration. Derive the manifest path from the allowlisted
repository and the fixed `latest` tag. Hash the exact index bytes against the
claim before reservation. Pass the synthetic bearer only on that request.
The transport follows no redirect, performs no authentication retry, and
bounds response headers, body, and elapsed time. The journal accepts only a
complete `201` reply with one exact digest header. An ambiguous reply leaves
the reservation unresolved. Keep existing release graph and provenance checks
as separate admission requirements for any hosted adapter.
[OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/) ·
[Docker registry authentication](https://docs.docker.com/reference/api/registry/auth/) ·
[RFC 6750 bearer security](https://www.rfc-editor.org/rfc/rfc6750.html) ·
[HTTP semantics](https://www.rfc-editor.org/rfc/rfc9110.html)
