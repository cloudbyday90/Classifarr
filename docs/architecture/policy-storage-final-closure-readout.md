# Policy Storage Final Closure Readout

> **Historical migration tooling.** Classifarr [retired the policy migration scripts](documented-npm-corrections.md#retired-policy-migration-scripts)
> on December 25, 2026. The migration commands, runner files and flags
> described here are no longer available.

## Intent

The policy storage final closure readout generates the final operator-facing
storage-migration closure decision from the policy storage
completion-checkpoint artifact.

The readout answers one question: can policy storage migration closure be
treated as complete right now? If not, it reports the blocking category:

- component evidence,
- roadmap evidence,
- compatibility-removal audit evidence,
- validation evidence,
- changelog evidence,
- artifact validation,
- side effects.

It also exposes repository `implementationReadiness` and active-installation
`instanceCutover` as separate bounded summaries. A ready repository with a
pending installation cutover remains blocked for final closure, but is not
reported as an incomplete product implementation.

The service does not collect evidence, run commands, write files, write
manifests, mutate storage, or run Git. It only classifies a supplied
machine-readable checkpoint artifact into a stable completion decision.

## Official-Source Research

- NIST SSDF emphasizes secure development practices across the software
  lifecycle. The readout applies this by refusing to claim closure unless the
  checkpoint artifact and nested validation evidence already prove completion.
- NIST SP 800-128 frames secure configuration management as controlled,
  monitored change. The readout is the final control point after checkpoint
  evidence is generated; it classifies evidence without mutating it.
- SLSA artifact verification requires comparing provenance and expected values.
  The readout validates a versioned checkpoint-artifact fingerprint and
  replays retained evidence before it accepts an artifact status.
- OWASP input-validation guidance supports server-side allowlisting. The
  readout rejects wrappers that are historical, malformed, altered, or missing
  the bounded inputs required for replay.
- OWASP Logging guidance recommends logging security-relevant events with
  enough context for follow-up without exposing sensitive data. The readout
  keeps bounded blocker categories and risk metadata instead of full command
  logs or raw evidence dumps.
- Git `mv` documents explicit file moves. The module cutover uses mechanical
  moves plus focused tests so repository history remains inspectable.

Sources:

- NIST Secure Software Development Framework:
  <https://csrc.nist.gov/projects/ssdf>
- NIST SP 800-128:
  <https://csrc.nist.gov/pubs/sp/800/128/upd1/final>
- SLSA Verifying Artifacts:
  <https://slsa.dev/spec/v1.2/verifying-artifacts>
- OWASP Input Validation Cheat Sheet:
  <https://cheatsheetseries.owasp.org/cheatsheets/Input_Validation_Cheat_Sheet.html>
- OWASP Logging Cheat Sheet:
  <https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html>
- Git `mv` documentation:
  <https://git-scm.com/docs/git-mv>

## Recommendations

### Verify Then Consume The Storage Checkpoint Artifact

The final readout should validate the current checkpoint wrapper fingerprint
and replay it from retained component, roadmap, completion-audit, validation,
changelog, and side-effect inputs before consuming the replayed artifact.

Pros:

- keeps the final decision small and auditable,
- detects altered or self-consistent forged artifact summaries,
- avoids trusting caller-controlled checkpoint status fields,
- creates a single release/operator handoff contract.

Cons:

- historical, stale, malformed, altered, or unreplayable checkpoint artifacts
  block closure and must be regenerated.

### Preserve Blocker Categories

The readout should map checkpoint failure categories directly to
operator-facing statuses.

Pros:

- tells operators what to fix next,
- avoids a generic "not complete" result,
- keeps completion evidence actionable.

Cons:

- callers must understand the bounded status IDs.

### Publish Repository And Installation Scope Separately

The readout should return replayed repository implementation and
active-installation cutover states independently. When only cutover is pending,
the operator summary and next step must say so without exposing installation
configuration or relaxing final closure.

Pros:

- distinguishes release readiness from per-installation progress,
- keeps final closure fail-closed,
- gives a precise next action without database or media-server details.

Cons:

- consumers must not treat repository readiness as deletion authorization.

### Reject Side Effects

The readout should not write files, run commands, mutate storage, or run Git.

Pros:

- prevents the final completion decision from changing the evidence it audits,
- keeps the service deterministic and unit-testable,
- makes command execution explicit in outer workflows.

Cons:

- workflows need to write the JSON output outside the service boundary.

## Final Recommendation Stack

Use this stack for policy storage final closure readout:

1. Require a current policy storage completion-checkpoint artifact.
2. Require a valid versioned fingerprint and bounded provenance.
3. Require retained inputs and exact deterministic artifact replay.
4. Use only the replayed artifact for the final decision.
5. Require the artifact and nested policy storage checkpoint to be complete
   and valid.
6. Map blocked checkpoint states to component, roadmap, removal-audit,
   validation, or changelog blockers.
7. Reject file writes, storage mutation, Git commands, command execution, and
   manifest writes in the readout contract.
8. Emit a stable operator summary with the final decision and next action.
9. Emit semantic `nextStep.stepId = policy_storage_closure_complete` when
   storage closure evidence is complete.
10. Emit `policy_storage_instance_cutover` when repository implementation is
    ready but active-installation cutover remains incomplete.

## Implementation Outcome

Implemented:

- Added `policyStorageFinalClosureReadout.mjs`.
- Added `generate-policy-storage-final-closure-readout.mjs`.
- Added root npm script `policy:storage-final-closure-readout`.
- Added focused tests for:
  - complete readout generation,
  - missing checkpoint artifact evidence,
  - component evidence blocker mapping,
  - roadmap, removal-audit, validation, and changelog blocker mapping,
  - forbidden side-effect rejection,
  - readout validation invariants,
  - semantic `nextStep` handoff.
- Added the final closure readout suite and this design doc to the fixed
  validation evidence command set.
- Added a checkpoint-artifact integrity boundary that fingerprint-validates and
  deterministically replays version 4 checkpoint artifacts before the readout
  uses them. Missing, altered, historical, non-replayable, or replay-divergent
  wrapper evidence now fails closed with artifact-validation status.
- Added public CLI verification for complete artifacts, tamper rejection with
  no output by default, and explicitly allowed blocked diagnostics.
- Added explicit repository implementation and active-installation cutover
  summaries, with a dedicated pending-cutover operator decision and next step.

The readout checked the checkpoint artifact for completion.

[Archived example for the retired `policy:storage-final-closure-readout` script](https://github.com/cloudbyday90/Classifarr/blob/e6e4f31a06316481a0426b7fb7fe86cf914ce78c/docs/architecture/policy-storage-final-closure-readout.md?plain=1#L179-L184)

## Next Step

Use the final closure readout to perform the policy storage current closure audit
against current storage evidence. If the readout is complete and all storage
requirements are proven by current artifacts, the policy storage current closure
audit can proceed. If not, continue with the exact blocker category reported by
the readout.
