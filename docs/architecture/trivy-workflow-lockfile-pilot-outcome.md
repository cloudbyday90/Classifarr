# Trivy workflow lockfile pilot outcome

On December 2, 2026, a disposable checkout of
`9bac0c087b41b8daf4f8e908bbec01e14d70f55b` generated an expanded lock with
GitHub's `gh-actions-lock` `v0.5.1`. Two independent generations from the
original lock produced identical bytes. Both workflow files and the
existing Copyright Compliance entries matched the originals. The pilot
ran lock generation and verification locally.
[Pilot design](trivy-workflow-lockfile-pilot-design.md) ·
[Generator release](https://github.com/github/gh-actions-lock/releases/tag/v0.5.1)

| Artifact | SHA-256 |
| --- | --- |
| Verified Windows x64 generator | `24377e9ed1f53d131157649741ac003fd563f0b4d21b4a7a978881f67a412888` |
| Original lock | `6108c815ae6933559534217559bb509ac53482e227c10c4371ca8e69ac03bead` |
| Trivy workflow | `aabdd6e0b9596946b47ca71e7134cd750d7fcef299c488fb1c5615926af1e3ff` |
| Copyright Compliance workflow | `8f23e3ecaec318135a9537a7a571baa2a983c30886dccb18dc87a27f81b233ef` |
| Expanded fixture lock | `a2644f05ecb9bea7e2142c4667661c648a919eedbebc2000940642c5a3eeed6e` |

An independent traversal of the pinned GitHub manifests matched three
direct and five nested action paths, represented by seven repository
commits across five repositories. The direct and nested Checkout pins
are distinct. Cache restore and save share a repository commit. The
manifest identities below matched public GitHub metadata and the lock.
[GitHub lockfile behavior](https://docs.github.com/en/actions/concepts/security/workflow-dependency-lockfiles)

| Repository | Owner ID | Repository ID |
| --- | ---: | ---: |
| `actions/checkout` | 44036562 | 197814629 |
| `actions/cache` | 44036562 | 215566462 |
| `aquasecurity/trivy-action` | 12783832 | 268833180 |
| `aquasecurity/setup-trivy` | 12783832 | 869952525 |
| `github/codeql-action` | 9919 | 259445878 |

| Disposable check | `--verify-local` | `--verify` |
| --- | --- | --- |
| Complete generated lock | Accepted | Accepted |
| Remove the nested Checkout commit | `incomplete-lockfile` | `incomplete-lockfile` |
| Remove the shared Cache commit | `incomplete-lockfile` | `incomplete-lockfile` |
| Change Setup Trivy's repository ID | Accepted | `repo-replaced` |
| Change Setup Trivy's owner ID | Accepted | Accepted |

The existing Classifarr guard accepted the original lock and rejected
the expanded fixture at its exact scope check. Keep the current lock in
service. Before adding Trivy, configure the guard to require both exact
workflow scopes, the reviewed transitive graph, and independent checks
of each repository and owner ID. Qualify the hosted Trivy and Copyright
Compliance runs against the expanded lock in a later batch. Full-SHA
pins and a lock add Action provenance. The Setup Trivy installer, the
Trivy binary and the scan database have their own supply chains.
[Pinned Setup Trivy definition](https://github.com/aquasecurity/setup-trivy/blob/3fb12ec12f41e471780db15c232d5dd185dcb514/action.yaml) ·
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/)
