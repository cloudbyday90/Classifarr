# Classifarr single-publisher cutover

**Status: proposed.** This is a design and a staged implementation plan, not authorization to change registry grants, deploy a publisher, or cut over. Builds, releases, and registry settings stay as they are until a separately reviewed rollout.

## Why change the topology?

[PR #601 and the release evidence baseline](../operations/release-promotion-evidence.md) define what Classifarr signs and what a consumer can verify. The [read-only legacy cutover rehearsal](classifarr-release-receipt-cutover-assessment-outcome.md) shows why both original receipt and journal inventories are needed, but it does not establish control over hosted writers. At the reviewed baseline and subsequent main snapshot, `.github/workflows/ci.yml` and `.github/workflows/promote-published-release-image.yml` had identical blobs. That shows source continuity, not installed permissions, old-ref rerun behavior, a drained queue, or retirement of external writers. A skipped CI job is not a control.

Use a single logical authority for writes, not a convention that callers are expected to follow. Classifarr owns the publisher and evidence. Runbrace may independently consume the public contract but is not required. Use existing operator-owned infrastructure; do not require S3, a paid service, a collector change, or minute polling.

## Target design

1. **CI builds and submits.** Build/test jobs hand off immutable artifact references and a verifiable provenance binding, not registry commands or reusable write credentials. If a build needs staging storage it must be outside the production package scope and use separate authority. A bounded event-driven submission is primary; retries or reconciliation look up durable existing work. Submission authenticates caller identity, immutable source revision, expected workflow/ref, purpose, and exact artifact digest against configured allowlists before recording the request.
2. **One logical publisher decides and writes.** Run the Classifarr-owned process outside the legacy workflow authority. Keep live mutation rights only in that publisher for the enrolled package. Use distinct read-only verifier credentials (or public reads) and separate delete authority; automated cleanup remains disabled for the first rollout. An admin emergency path is not normal CI and must be documented and fenced for an exclusive handover. A standby never writes while the original writer can still act.
3. **Reuse the existing receipt/custody work.** Preserve v1 bytes, IDs, verdicts and journal history. Route explicitly by version with no fallback. Accept a request durably before ACK, record a durable write-start/permit before the effect, and retain exact terminal evidence or a hold. An exact retry returns the original status without repeating a write. Same identity with different bytes is refused or held for review. A lost response becomes uncertain and is reconciled using independent readback; never assume a timeout means no write. Preserve per-registry outcomes, including when Hub succeeds and GHCR fails. Do not synthesize a historical observation.
4. **Scope and serialize.** Configure source provider and immutable repository ID, registry authority/package, allowed target and operation, and enrolled trust. Use release identity when it exists; a pre-release version job instead needs the immutable tag object, source revision, build attempt and expected image graph. Never backfill a made-up release identity. Fence overlapping mutations across releases and attempts, including alias promotion and intersecting cleanup, while allowing unrelated targets. Validate exact OCI subject/graph before attestation. A future cleanup path must require reviewed explicit tag-to-digest identities and a current retained graph; no blanket deletion.
5. **Pause without losing work.** An operator-controlled maintenance gate blocks new effect admissions and retains queued requests without acknowledging unsaved work. Let already-started effects settle or hold them explicitly. Freeze claims and resumption across processes or generations until handover is verified. GitHub [concurrency](https://docs.github.com/en/actions/concepts/workflows-and-actions/concurrency) can reduce overlap but cannot substitute for durable custody, fencing, and settlement. Health output should distinguish queued, admitted, started, held, terminal, oldest age and evidence gaps without revealing secrets.

## Repository-agnostic enrollment: first-slice acceptance gate

Use the same publisher build, request decoder, and admission logic for every enrolled repository. Classifarr is the first consumer of that implementation, not a special case. Adding a second repository must require only a reviewed enrollment entry and that repository's producer wiring against the same contract, not a code change, an exception, or a new publisher workflow. Runbrace remains an optional, read-only consumer of publication evidence and is not part of enrollment or publishing.

- **Pin the request and enrollment contracts.** Use the proposed schema and sample enrollments below as the initial contract; pin the validated schema and fixture corpus in the first implementation PR. A request identifies the source provider instance, immutable repository ID, revision and workflow/ref, release or immutable tag/build attempt, operation, and immutable artifact/OCI digest. Verify authenticated provenance against those values. The server-side enrollment binds that source and its trusted caller policy to approved operations and exact registry authority, namespace/package, and target aliases. The publisher derives authority from enrollment; a caller-supplied target is only a claim to verify and cannot select credentials or expand scope. Store credential references, not credentials, in configuration.
- **Prove the positive and negative paths.** Run the same unchanged publisher build against Repo A → disposable target A and Repo B → disposable target B with only enrollment data and typed input differing. Both must produce their own durable receipt with the correct source and target. Using otherwise valid requests, prove Repo A → target B and Repo B → target A are refused before any write permit or registry call, including when a caller supplies the other target explicitly. Also deny an unenrolled repo and a mismatched authenticated source or artifact digest. Assert zero mutations and no successful publication receipt for denied requests.
- **Keep staging and cutover separate.** The first slice is disabled by default and uses local stubs; label stub evidence separately from real provider evidence. Provider testing on disposable targets, removal of legacy write grants, and production activation are separate approvals. A passing enrollment test does not establish exclusive production write authority.

### Draft wire contract and fixtures

The [proposed publisher request v1 JSON Schema](./classifarr-publisher-request-v1.schema.json) defines the producer submission shape. It is separate from the signed publication receipt and does not change receipt v1, the provider-neutral receipt design, or journal history. Reject unknown versions and extra fields. IDs are opaque strings, not numbers. Treat matching field values as necessary but not sufficient: the source adapter must independently verify provenance, caller identity, revision and workflow against enrollment before durable acceptance. Resolve registry authority and credentials from enrollment; never use the request to choose a credential or route an arbitrary network call. Derive durable work identity from verified source, immutable subject and attempt, operation, and enrolled target. Compare request digests separately: an exact replay returns the existing outcome; changed bytes for the same identity cannot obtain a second permit.

**Synthetic example: Repo A submits an alias promotion**

```json
{
  "schema": "classifarr.publisher-request.v1",
  "source": {
    "providerInstance": "https://source.example.invalid",
    "repositoryId": "repo-01",
    "revision": "revision-a",
    "workflowIdentity": "build-release",
    "workflowRef": "refs/tags/v1.0.0"
  },
  "subject": {
    "kind": "release",
    "releaseId": "release-a",
    "buildAttemptId": "build-a"
  },
  "operation": "promote-alias",
  "artifact": {
    "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "provenanceDigest": "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
  },
  "target": {
    "registryAuthority": "registry.example.invalid",
    "repositoryPath": "disposable/a",
    "reference": "latest"
  }
}
```

**Illustrative enrollment fixture (server-side, no secrets)**

```json
{
  "sourceProviderInstance": "https://source.example.invalid",
  "enrollments": [
    {
      "repositoryId": "repo-01",
      "trustPolicyRef": "fixture-issuer-a",
      "workflowIdentity": "build-release",
      "workflowRefPolicyRef": "fixture-version-tags",
      "allowedOperation": "promote-alias",
      "allowedTarget": {
        "registryAuthority": "registry.example.invalid",
        "repositoryPath": "disposable/a",
        "reference": "latest"
      },
      "writerCredentialRef": "disposable-a-writer"
    },
    {
      "repositoryId": "repo-02",
      "trustPolicyRef": "fixture-issuer-b",
      "workflowIdentity": "build-release",
      "workflowRefPolicyRef": "fixture-version-tags",
      "allowedOperation": "promote-alias",
      "allowedTarget": {
        "registryAuthority": "registry.example.invalid",
        "repositoryPath": "disposable/b",
        "reference": "latest"
      },
      "writerCredentialRef": "disposable-b-writer"
    }
  ]
}
```

The second repository uses the same request shape, with its own authenticated provenance, subject, artifact, and enrolled target. In the intended acceptance harness, both own-target requests are schema-valid and admitted. Swapping only their targets keeps the requests schema-valid but must produce an enrollment denial, with no write permit, registry call, or successful publication receipt. A missing attestation subject digest, a numeric repository ID, unknown fields, or an unknown request version instead fails schema validation. The exact trust policy and canonical serialization are implementation deliverables, not implied by the example.

The draft names one registry target. The [single-target rehearsal](classifarr-single-target-publisher-outcome.md)
qualifies that authority using independently enrolled synthetic repositories.
The [paired local contract](classifarr-publisher-enrollment-contract.md)
continues to authorize its separately reviewed Docker Hub and GHCR pair.

### Artifact custody: first-slice acceptance gate

Treat **request recorded** and **verified bytes staged** as distinct durable states. A receipt for intake acknowledges only the request, not possession of the artifact or permission to publish it. The enrolled source adapter must resolve a provider-scoped, immutable artifact identifier tied to the authenticated workflow run and source revision. Do not fetch a caller-supplied URL or silently substitute a similarly named artifact from another run or repository. Verify the transport archive's integrity separately from the OCI and provenance digests, then record custody only once the exact verified bytes are durable in an operator-owned store. Store locators and transport evidence in the private journal, not in the portable signed publication receipt. The default test uses a local store and stub adapter; GitHub Actions artifacts are one optional transport, not a core requirement.

The disabled implementation must prove these cases through the same admission entry point used by both enrolled repositories:

| Scenario | Required result |
| --- | --- |
| The provider artifact expires, is deleted, or is unavailable before staging | Keep the request and reason on hold. No write permit, registry call, or successful publication receipt. |
| An available artifact resolves to the wrong repository/run, has a corrupt archive, or fails OCI or provenance verification | Refuse or hold the request without using the bytes or obtaining a write permit. Never substitute another artifact. |
| Verified staging succeeds, then the upstream copy disappears while the publisher is paused | Restart with the source unavailable. Resume from the same verified local bytes and original request identity. Emit exactly one registry effect when the gate reopens; an exact retry returns the existing result. |
| A crash leaves incomplete staging, or staged bytes disappear or change before resumption | No write permit until custody and digests are independently reverified. Do not treat partial files or stale journal state as staged; retain unresolved evidence. |

The [local registry and custody rehearsal](classifarr-single-target-registry-rehearsal-outcome.md)
proves these boundaries using a pinned synthetic provider and disposable
Distribution instances.

The [OCI referrer rehearsal](classifarr-oci-referrer-publication-outcome.md)
qualifies native discovery and the separately journaled compatibility
index write before alias promotion.
The [reconciliation rehearsal](classifarr-oci-referrer-reconciliation-outcome.md)
qualifies recovery of a held compatibility index with an independently
confirmed dispatch, exact readback, and a durable audit.

## Recommended workflow and permission changes

| Surface | Recommended change |
| --- | --- |
| `ci.yml` build/version and dispatch paths | Replace production image pushes with immutable build handoff. Leave PR/branch builds read-only for production. Bind all executable workflow/reusable caller revisions to known evidence. |
| `promote-published-release-image.yml` and manual promotion | Submit the same typed production request for automatic and manual routes. Keep staged wiring disabled by default; no raw push fallback or separate manual writer. |
| Attestations and tag cleanup | Route attestations through the same custody port. Keep scheduled/manual automated cleanup disabled at initial cutover; qualify and review the separate delete capability later. |
| Docker Hub | Verify effective rights for the exact repository in [Docker Hub access management](https://docs.docker.com/docker-hub/repos/manage/access/). Choose the least-privileged supported publisher identity for this account; keep delete/admin out of routine publishing, retire superseded grants and verify effective access with admin records. |
| GHCR | Review package inheritance and [Manage Actions access](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility). Existing repository/package grants can enable writes with a workflow token; changing current workflow YAML is not proof that older refs or reruns cannot write. Remove broad write authority at the package boundary once old work is accounted for. |
| Restore and operator observability | Keep a separately protected current generation/journal witness. Check exact snapshot linkage and known holds before any writer enables. Report gaps rather than “healthy” when inventories are partial. |

## Delivery slices and acceptance

1. **Stage one actual producer-to-publisher handoff on disposable targets.** Wire the version graph, attestation, and `latest` operations through the same admission interface. Reuse the existing v1/v2 and typed-lane fixtures instead of rewriting them. Start with registry stubs; prove provider behavior on disposable targets only with separate authorization. Meet the repository-agnostic enrollment and artifact custody gates above, then check exact duplicate ACK and changed-body refusal, concurrent submissions, pause/resume preserving request identity, crashes before/after durable permit, lost response, Hub success with GHCR failure, and stale restore/refused rollback. Evidence must distinguish mocked provider behavior from actual provider readback.
2. **Inventory live rights and obligations read-only before scheduling cutover.** For one bounded window, reconcile all old refs, retries, enabled workflows, manual/external writers, and queued/running/already accepted work. Obtain provider-admin records for effective direct/inherited write/delete/admin grants, plus registry-local receipt/journal heads and independently protected current restore evidence. An incomplete export or unknown authority stays HOLD.
3. **Supervised cutover only after a separate approval.** Close every admission route that can start legacy work, preserve queued/new requests, and account for started effects before transferring authority. No switch if an untracked old path can still acquire write permission or obligations cannot be reconciled. Retire old grants and verify exclusivity at both providers before enabling the new writer. Confirm healthy receipt flow and settled or intentionally held originals before reopening production admission. Keep the existing consumer and polling schedules unchanged in this rollout.
4. **Rollback must not create a second writer.** Pause new effects, settle or hold active work, verify journal and independent witness at the same current cut, and re-enable an old writer only if it sees and honors all current fences and generations after exclusive handover. If not, remain paused with durable intake; do not restore a stale snapshot or bypass the journal to recover availability.

**First implementation PR:** add the disabled, configuration-driven handoff and disposable end-to-end tests. No live credential, workflow activation, cleanup, or consumer changes in that slice.

The first slice is covered by the [local handoff design](classifarr-single-publisher-handoff-design.md)
and [rehearsal outcome](classifarr-single-publisher-handoff-outcome.md).
