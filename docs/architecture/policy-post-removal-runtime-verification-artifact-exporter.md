# Policy Post-Removal Runtime Verification Artifact Exporter

> **Historical migration tooling.** Classifarr [retired the policy migration scripts](documented-npm-corrections.md#retired-policy-migration-scripts)
> on December 25, 2026. The migration commands, runner files and flags
> described here are no longer available.

## Intent

The post-removal runtime verification artifact exporter generates a
machine-readable verification artifact from:

- controlled-removal apply-result JSON,
- import/reference scan evidence,
- focused runtime/import check evidence,
- focused and full validation evidence.

This component does not remove files, scan source itself, mutate storage, or run
Git. It turns explicit evidence into a verification artifact. Only a completed
verified apply can authorize the next bounded compatibility-removal batch; a
verified partial prefix is retained solely for blocker resolution.

Before verification, the exporter builds one SHA-256 runtime-evidence artifact.
It binds every supplied scan, runtime check, and validation result to the
fingerprint of the applied controlled-removal review.

## Official-Source Research

- Git `grep` documents source searching as a way to inspect tracked content.
  This component consumes explicit reference-scan evidence instead of assuming
  removed paths are no longer used.
- NIST SSDF recommends verification and evidence as part of secure software
  development. This component requires apply, reference, runtime, and validation
  proof before cleanup can continue.
- OWASP API9:2023 Improper Inventory Management warns that stale unmanaged
  surfaces expand attack surface. This component keeps removal progress tied to
  inventory and verified absence of references.
- Node.js file-system APIs support ES Module import syntax for bounded local
  file I/O. The exporter uses file reads/writes only for explicit evidence
  artifacts.
- SLSA verification guidance states that provenance must be inspected against
  expectations to provide value. The public exporter test verifies its real
  JSON inputs and outputs retain the reviewed-removal binding.
- NIST SP 800-204D describes supply-chain security measures across CI/CD flow
  stages. The exporter preserves a traceable apply-to-verification handoff and
  rejects evidence from another review.

Sources:

- Git `grep` documentation:
  <https://git-scm.com/docs/git-grep>
- NIST Secure Software Development Framework:
  <https://csrc.nist.gov/projects/ssdf>
- OWASP API9:2023 Improper Inventory Management:
  <https://owasp.org/API-Security/editions/2023/en/0xa9-improper-inventory-management/>
- Node.js file system API:
  <https://nodejs.org/api/fs.html>
- SLSA, Verifying Artifacts:
  <https://slsa.dev/spec/v1.2/verifying-artifacts>
- NIST SP 800-204D:
  <https://csrc.nist.gov/pubs/sp/800/204/d/final>

## Recommendations

### Consume Apply Evidence, Do Not Infer It

The exporter should require controlled-removal apply-result JSON so it can
verify the exact paths that were removed and the apply result count.

Pros:

- prevents verification of the wrong path set,
- keeps runtime checks tied to the reviewed removal batch,
- makes failed or partial apply evidence block the next batch.

Cons:

- operators must preserve the apply-result artifact.

### Require Reference And Runtime Evidence

The verifier should require completed import/reference scan evidence for every
removed path and at least one focused runtime/import check.

Pros:

- catches stale imports before more paths are removed,
- keeps verification evidence specific to the removal batch,
- prevents broad full-suite success from hiding a missing reference scan.

Cons:

- separate scan/check tooling must produce input evidence.

### Require Focused And Full Validation Evidence

The verifier should require both focused checks and full validation evidence so
the next batch is not authorized from narrow checks alone.

Pros:

- protects local runtime behavior and broader regressions,
- gives next-batch authorization a single verified artifact to consume,
- keeps validation evidence auditable.

Cons:

- verification cannot pass until full validation output is available.

### Verify The Public Artifact Chain

Run the public command against a disposable JSON fixture that represents the
nested apply-result output of controlled removal. A verified run must write
matching verification, runtime-evidence, and wrapper artifacts. Incomplete
scan coverage, remaining references, or evidence bound to another review must
not write outputs unless an operator explicitly requests a blocked diagnostic.

Pros:

- verifies the actual CLI argument, file, and JSON boundaries rather than only
  the in-memory service,
- proves the next-batch handoff retains the same reviewed-removal provenance,
- keeps blocked evidence visible only through an explicit operator action.

Cons:

- process-level tests are slower than service-only tests,
- fixture evidence must remain structurally faithful to the controlled-apply
  output contract.

## Final Recommendation Stack

Use this stack for post-removal runtime verification artifact export:

1. Require controlled-removal apply-result JSON.
2. Require completed import/reference scan evidence for every applied path.
3. Block if any removed path is still referenced.
4. Require focused runtime/import check evidence.
5. Require focused and full validation evidence.
6. Reject storage mutation and Git-command side effects.
7. Bind supplied evidence to the exact applied removal-review fingerprint and
   reject altered or cross-batch evidence before runtime verification succeeds.
8. Write the standalone runtime evidence artifact. Only a completed verified
   apply may feed next-batch authorization; retain a verified partial prefix
   solely as a bounded blocker-resolution diagnostic.
9. Write nested verification JSON and optionally a wrapper artifact for audit
   trails.
10. Verify the public artifact chain preserves apply provenance and fails
    closed for incomplete, referenced, or cross-review evidence.

## Implementation Outcome

Implemented:

- Renamed the artifact service to
  `policyPostRemovalRuntimeVerificationArtifact.mjs`.
- Renamed the generator to `generate-policy-post-removal-verification.mjs`.
- Renamed the root npm script to `policy:post-removal-verification`.
- Updated the contract version to
  `policy.post_removal_runtime_verification_artifact.v2`.
- Renamed exports to:
  - `POLICY_POST_REMOVAL_RUNTIME_VERIFICATION_ARTIFACT_STATUS_IDS`,
  - `POLICY_POST_REMOVAL_RUNTIME_VERIFICATION_ARTIFACT_RISK_IDS`,
  - `buildPolicyPostRemovalRuntimeVerificationArtifact`,
  - `validatePolicyPostRemovalRuntimeVerificationArtifact`.
- Replaced runtime `nextPhase.phaseId` with semantic `nextStep.stepId`.
- Added a nested `policy.post_removal_runtime_evidence_artifact.v2` evidence
  artifact so the verifier receives only review-bound scan, check, and
  validation evidence with the applied execution-plan artifact fingerprint.
- Added focused tests for:
  - verified post-removal runtime artifact generation,
  - blocked removed-path reference evidence,
  - blocked runtime check evidence,
  - forbidden side-effect rejection,
  - artifact validation invariants.
- Added a `partial_apply_verified` artifact state for an exactly scoped,
  fingerprint-bound applied prefix. It remains non-authorizing, emits only the
  blocker-resolution next step, and requires `--allow-blocked` for public
  diagnostic output.
- Added `generatePolicyPostRemovalVerification.test.mjs` to verify the public
  command writes coherent verification, runtime-evidence, and wrapper outputs
  only for a reviewed applied-removal result with complete evidence. The test
  also proves the default no-output behavior for incomplete scan coverage and
  cross-review evidence, plus explicit blocked diagnostics for remaining
  references.

The exporter combined the apply result and verification input to produce
the runtime evidence and verification artifact.

[Archived example for the retired `policy:post-removal-verification` script](https://github.com/cloudbyday90/Classifarr/blob/e6e4f31a06316481a0426b7fb7fe86cf914ce78c/docs/architecture/policy-post-removal-runtime-verification-artifact-exporter.md?plain=1#L184-L191)

## Next Step

Use the generated runtime-evidence JSON as input to the semantic next-batch
authorization contract. The next module cutover should be **Compatibility
Removal Completion Audit module naming cutover**.
