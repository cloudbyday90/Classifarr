# Trivy workflow lockfile pilot design

Copyright Compliance qualified a generated lock and independent owner
and repository checks for two direct actions. Trivy supplies a bounded
test of nested dependencies. The pinned Trivy action is composite and
declares Setup Trivy and Actions Cache. Its current workflow performs
filesystem and configuration scans with SARIF uploads.
[Copyright Compliance outcome](copyright-workflow-lock-identity-outcome.md) ·
[Pinned Trivy definition](https://github.com/aquasecurity/trivy-action/blob/ed142fd0673e97e23eac54620cfb913e5ce36c25/action.yaml)

| Option | Benefit | Cost |
| --- | --- | --- |
| Generate Trivy coverage in a disposable checkout | Measures the full observed action graph and its interaction with the existing lock | Qualifies generation and verification locally |
| Extend the hosted lock immediately | Applies lock enforcement to the scan workflow | Requires changing the active lock scope and qualifying both workflows together |
| Continue direct SHA pinning | Keeps the currently reviewed action references with the existing scan jobs | Nested references still need separate inventory and maintenance |

Use the disposable option on the current `main` revision. Verify the
publisher's `gh-actions-lock` `v0.5.1` digest, generate for just Trivy
with `--no-narrow`, and require byte-stable regeneration. Verify that
the fixture retains the existing Copyright Compliance scope and both
workflow files. Trace the full exact action references through the
public GitHub manifests, including sub-actions and repeated repository
identities. Compare them with the generated workflow membership and
dependency IDs. Exercise removal of a nested entry in a disposable
copy and record the result of both verifier modes.
[GitHub lockfile semantics](https://docs.github.com/en/actions/concepts/security/workflow-dependency-lockfiles) ·
[Pinned generator](https://github.com/github/gh-actions-lock/releases/tag/v0.5.1)

Record the input revision, generated digest, observed dependency
graph, and tool results as separate entities and derivation evidence.
The pilot uses local fixture generation and public metadata reads.
Hosted Trivy enforcement and scan output would require a separately
qualified lock expansion.
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/)
