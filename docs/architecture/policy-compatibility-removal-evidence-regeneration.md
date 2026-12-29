# Policy Compatibility-Removal Evidence Regeneration

> **Historical migration tooling.** Classifarr [retired the policy migration scripts](documented-npm-corrections.md#retired-policy-migration-scripts)
> on December 25, 2026. The migration commands, runner files and flags
> described here are no longer available.

## Intent

Compatibility-removal closure evidence must describe the current checkout and
the current validation result. A predecessor artifact can document historical
work, but it cannot prove that the present execution-plan contract, source
reference state, or validation results still satisfy the closure conditions.

This component adds a read-only regeneration path. It receives a ready,
fingerprint-valid compatibility-deletion execution-plan artifact, a
fingerprint-valid next-batch authorization artifact, its applied removal-review
fingerprint, and current validation evidence. It derives the nested plan only
from that wrapper, then derives filesystem state and source-reference evidence
from the checkout. It emits a current completion-audit artifact only when that
one evidence chain validates. A raw nested plan is diagnostic data, not
authority. The path never treats a historical plan as current approval and
never deletes, archives, mutates storage, writes manifests, or runs Git.

## Official-Source Research

- NIST SP 800-218 describes secure development practices as additions to the
  SDLC that reduce exploitable vulnerabilities and their impact. Current
  closure evidence therefore binds the plan, checkout state, and validation
  instead of accepting a historical summary as a release decision.
- OWASP recommends server-side syntactic and semantic validation as early as
  possible. The command requires explicit JSON inputs, accepts only its fixed
  options, and asks the service to validate both their shape and their
  relationship before it writes an artifact.
- SLSA artifact verification compares provenance to trusted expectations and
  recommends failing unrecognized parameters. The regeneration path rejects a
  predecessor execution-plan contract and a blocked evidence chain by default;
  it never treats a caller-supplied ready flag as authority.
- GitHub's artifact-attestation guidance treats provenance as verifiable build
  context rather than an assertion made by a later caller. The regeneration
  path therefore distinguishes an absent evidence chain from a malformed
  supplied artifact, and never substitutes diagnostic output for approval.
- GitHub environments protect deployment workflows with explicit approval and
  scoped secrets. An approved release-installation record can establish what
  was deployed, but it cannot establish that a compatibility-removal plan was
  reviewed, applied, and verified.
- GitHub workflow artifacts have configurable retention and can be removed
  with their workflow run. Required deletion evidence must therefore be
  replayable from retained inputs instead of relying on an old downloaded JSON
  file.
- OWASP logging guidance favors useful security events without exposing
  sensitive values. Missing-input risks record stable evidence categories
  rather than echoing absent values. Regenerated output retains only the
  established replay inputs and bounded focused/full validation pass state; it
  does not include credentials, absolute filesystem paths, or copied policy
  payloads.

Sources:

- [NIST SP 800-218 Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final)
- [OWASP Input Validation Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Input_Validation_Cheat_Sheet.html)
- [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)
- [SLSA Verifying Artifacts](https://slsa.dev/spec/v1.2/verifying-artifacts)
- [GitHub Docs: Artifact Attestations](https://docs.github.com/en/actions/concepts/security/artifact-attestations)
- [GitHub Docs: Deployments and Environments](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)
- [GitHub Docs: Removing Workflow Artifacts](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/remove-workflow-artifacts)

## Options Considered

### Reuse The Historical Completion Artifact

Pros:

- no new collection work,
- records the originally reviewed removal batch.

Cons:

- does not prove the current plan contract or source state,
- permits stale validation to reach the closure gate,
- makes a historical partial manifest look like present completion.

### Recreate An Approved Plan Automatically

Pros:

- could produce a fresh artifact with little operator input.

Cons:

- silently manufactures readiness and approval,
- bypasses deletion gates, rollback evidence, and support stance,
- violates the explicit approval boundary for destructive work.

### Regenerate From A Current Fingerprint-Valid Plan Artifact

Pros:

- preserves operator approval and its exact fingerprint as inputs rather than
  fabricating them,
- derives path state and source references from the current checkout,
- rejects predecessor contracts and reports incomplete readiness clearly,
- is safe to run repeatedly because it is read-only.

Cons:

- cannot complete until deletion readiness produces a current execution-plan
  artifact,
- requires fresh validation evidence for each closure attempt.

### Treat A Running Release Image As Completion Evidence

Pros:

- quickly identifies a deployed immutable image and its declared source
  revision,
- helps select the checkout that should supply replay inputs.

Cons:

- proves neither a reviewed deletion plan nor a protected apply result,
- cannot bind the removal-review fingerprint to post-removal runtime evidence,
- would let image provenance bypass an intentionally separate authorization
  boundary.

This option is rejected. Release and installation evidence may select the
deployment under review, but they cannot substitute for the approved,
replayable compatibility-removal chain.

## Final Recommendation Stack

1. Require the ready, fingerprint-valid execution-plan artifact that carries
   the current `policy.compatibility_deletion_execution_plan.v2` contract;
   reject raw nested plan JSON at the public and service boundaries.
2. Require the fingerprint-valid next-batch authorization artifact and the
   exact applied removal-review fingerprint bound to its runtime evidence.
3. Derive the manifest and path state from the verified wrapper at generation
   time, and bind that wrapper fingerprint through authorization and completion
   audit evidence.
4. Resolve every relative CLI input and output from the same `--cwd` checkout
   that supplies manifest path state and source-reference evidence. Absolute
   paths remain explicit operator inputs.
5. Scan source roots for operational references, while treating only named
   control-plane manifest inventories as evidence rather than dependencies.
6. Require completed source scanning plus focused and full validation evidence.
7. Emit a current completion artifact even when it is incomplete, so downstream
   gates report the real readiness blocker.
8. Refuse blocked artifact writes by default; allow bounded diagnostic output
   only through an explicit operator flag.
9. In that explicit diagnostic mode, report each absent evidence category as a
   stable blocked risk. An unreadable explicitly supplied JSON path remains a
   command error, because it is not evidence absence.
10. Do not synthesize deletion approval, run deletion actions, or alter storage.
11. Pass only a complete, valid generated artifact to the storage closure gates.
12. Use OCI image provenance and protected installation records only to select
    the deployment and checkout for a regeneration attempt; require the
    independently approved deletion-plan, apply, and replay evidence to reach
    completion.

## Implementation Outcome

Implemented:

- `policyCompatibilityRemovalEvidenceRegeneration.mjs` composes a verified
  execution-plan wrapper, path-state, source-reference scan, and validation
  evidence into a durable regeneration record and nested completion-audit
  artifact.
- The retired `policy:compatibility-removal-evidence` script used
  `generate-policy-compatibility-removal-evidence.mjs` for read-only collection.
- Completion audits now require the same verified execution-plan wrapper that
  bound the authorization artifact. Raw nested plans, altered wrappers, and
  cross-chain wrappers cannot be rewrapped as current closure proof.
- Regeneration and the final-removal exporter require the same fingerprint-valid
  next-batch authorization artifact and applied removal-review fingerprint as
  the completion audit; neither adapter reconstructs approval from path checks.
- The source scanner distinguishes named control-plane inventory records from
  operational imports. It still reports a real import from an evidence service
  and marks evidence incomplete when a configured source root cannot be read.
- Focused tests cover complete, remaining, predecessor-plan, and incomplete
  source-scan outcomes.
- The public generator has an isolated-worktree artifact-chain test. It proves
  coherent current input can reach completion, remaining inventory remains
  observable, and predecessor plans or current operational imports fail closed.
  Blocked JSON is written only with explicit `--allow-blocked` diagnostic
  authorization.
- Explicit diagnostic mode now handles the realistic pre-approval state where
  a current execution plan, authorization artifact, review fingerprint, or
  validation artifact has not yet been created. It short-circuits before
  planning, source scanning, or completion-audit construction. The public
  command enforces that boundary before it resolves the execution-plan wrapper
  or walks a checkout. It emits only the exact missing categories with boolean
  input-presence flags. The compact record is non-authoritative, performs no
  side effects, validates only as a diagnostic, and cannot satisfy a closure
  gate. It does not write a nested completion-audit artifact. Default mode
  still exits before writing output; unreadable explicitly supplied JSON
  remains a command error.
- Relative evidence input and output paths now resolve from the requested
  `--cwd` checkout rather than the process caller directory. This keeps the
  verified artifacts, source scan, path state, and generated record in one
  checkout boundary while preserving explicit absolute-path support.

The collector combined the plan, authorization, review fingerprint and
validation evidence to regenerate the completion audit.

[Archived example for the retired `policy:compatibility-removal-evidence` script](https://github.com/cloudbyday90/Classifarr/blob/e6e4f31a06316481a0426b7fb7fe86cf914ce78c/docs/architecture/policy-compatibility-removal-evidence-regeneration.md?plain=1#L199-L209)

The `--cwd` option resolved relative artifact paths from the selected
checkout so that scans and outputs belonged to the same checkout.

The `--require-complete` flag made completion a release gate. Without it,
the collector could write a valid remaining-inventory record for review.
Blocked records required `--allow-blocked` and could never establish closure.
Only the nested completion audit could feed the current closure audit,
which in turn supplied the requirement audit.

The `--allow-blocked` mode recorded readiness without an approved chain.

[Archived example for the retired `policy:compatibility-removal-evidence` script](https://github.com/cloudbyday90/Classifarr/blob/e6e4f31a06316481a0426b7fb7fe86cf914ce78c/docs/architecture/policy-compatibility-removal-evidence-regeneration.md?plain=1#L226-L230)

A blocked run exited `1` and wrote only a diagnostic. It produced no
execution plan, authorization, review fingerprint, validation claim or
nested completion audit. An unreadable explicit path caused exit `2`
without output.

## Revalidation Outcome

The 8R.36.11 launcher was rerun in August 2026 after closure-map
reconciliation. It regenerated fingerprint-valid v3 repository validation
evidence and produced bounded blocked diagnostics from the existing
active-installation completion artifact. The repository component map was ready
and the remaining blocker was the active-installation approval chain, not a
source implementation gap. The launcher did not infer or replace that chain.

## 2026-08-17 Operational Re-evaluation

A read-only inspection of the running `Classifarr` container confirmed a
published immutable image identifier and its OCI source-revision label for
`v0.48.1-beta`. The labelled revision is an ancestor of the selected checkout,
not evidence that the current checkout has completed compatibility removal.

No current, reviewed compatibility-deletion execution-plan artifact, approved
apply record, or replay-valid post-removal completion artifact was available.
The operational result remains intentionally **blocked**. Re-running the
launcher with historical or release-installation evidence can validate the
fail-closed boundary, but cannot create the missing authorization chain.

The final bounded launcher run regenerated passed v3 validation evidence,
including the full server suite, and restored current changelog coverage for
the mapped storage-closure components. Its requirement audit has one remaining
risk: the current closure audit is incomplete because the retained completion
artifact is historical and blocked. This narrows the operational prerequisite
to the approved deletion-plan, apply, and replay chain rather than a repository
implementation, validation, or release-note gap.

## Next Step

Select the checkout matching the deployment under review, obtain the current,
fingerprint-valid, approved compatibility-deletion execution plan, protected
apply record, and replay-valid post-removal completion artifact through the
established deletion workflow, then rerun the bounded launcher. It will
regenerate fresh v3 validation evidence and current closure/requirement audit
artifacts from those explicit inputs. Do not substitute historical JSON,
checkout state, image provenance, or release-installation evidence for the
deletion approval chain.
