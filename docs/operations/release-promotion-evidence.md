# Classifarr release evidence: baseline and compatibility decision

PR #601 records the current Classifarr release-evidence baseline and the
decision needed before generalizing it. The PR is documentation only.
Classifarr owns the evidence about what its publisher did and observed.
No downstream collector, storage provider, or polling schedule is required.

## Already implemented on main

- [Receipt v1 wire contract](https://github.com/cloudbyday90/Classifarr/blob/eaa91697a92c39a8bd7500525de5632d1d85042b/docs/operations/classifarr-release-receipt-v1.md):
  signed intent, write-started, and result envelopes with exact
  predecessor linkage, canonical bytes, and caller-pinned subject and key.
- [Conformance and qualification evidence](https://github.com/cloudbyday90/Classifarr/blob/eaa91697a92c39a8bd7500525de5632d1d85042b/docs/architecture/classifarr-release-receipt-contract-outcome.md):
  shared Node and Python/OpenSSL fixtures, multiple synthetic publishers,
  separate operation IDs for adjacent large publisher IDs with the same
  release and target, numeric wire ID rejection, and exact replay.
- [Alias publisher qualification](https://github.com/cloudbyday90/Classifarr/blob/eaa91697a92c39a8bd7500525de5632d1d85042b/docs/architecture/classifarr-alias-publisher-design.md):
  the disabled Docker Hub alias path qualifies write custody, interruption
  and partial-failure behavior with test fixtures. This is not rollout
  evidence, and the version-tag path that writes before a release exists
  still needs its own production decision.

- [V1 version isolation](https://github.com/cloudbyday90/Classifarr/commit/cb1e7408de8f940e000b12d59239c3cb46345744):
  the existing v1 reader rejects unknown schemas and signatures over another
  format's domain. The v1 control keeps its original verdict and hashes.
  This qualifies the v1 side in isolation, not a dual-version reader or
  cross-version journal.

V1 supports more than one repository without code changes within its
GitHub and Docker Hub scope. GitHub repository names, positive unsigned
64-bit decimal ID strings, Docker Hub targets, and the independently
pinned subject/key are part of that contract. Exact large strings do not
make v1 a general opaque-ID format. An existing v1 signature, predecessor
hash, operation ID, or journal entry must retain its existing meaning.

## Decision for this PR

Keep v1 readable as-is. Specify a separately versioned provider-neutral
wire format for subsequent implementation. Do not retrofit provider
scope into v1 bytes, broaden v1 trust, or regenerate historical receipts.

| Boundary | Requirement for the next version |
| --- | --- |
| Publisher | A normalized provider-instance identifier defined by enrollment, plus a bounded immutable repository ID. Names and URLs are metadata; a rename does not change identity. |
| Release IDs | Bounded opaque strings. Preserve the exact value from the provider boundary without trimming, numeric conversion, or Unicode normalization. Losslessly extract numeric provider tokens before parsing or reject them; receipt wire IDs must be strings. |
| Target | Structured registry authority, image repository, and alias or tag. Define canonicalization and equality explicitly. |
| Operation | Stable identity from provider instance, repository ID, release ID, operation kind, and target. Bind attempt, revision, and requested digests in the signed evidence, not in the operation key. |
| Trust | Independently enroll issuer and key for an exact provider instance, repository, target, purpose, and validity window. Validate scope at every phase. An envelope cannot enroll its own trust. |
| Wire | Versioned schema and Ed25519 signature domain, RFC 8785 canonical UTF-8 payload, exact hash and predecessor boundaries, and strict parsing. Reject duplicate decoded names, invalid UTF-8, unsupported versions, and noncanonical bytes. |

## Next implementation slice: versioned reads and shared write custody

Keep the first implementation offline and read-only with respect to the
registry. Do not add a second writer or switch the existing v1 publisher.

1. **Pin the contract.** Specify the new schema, signature domain, canonical
   bytes and independent verification vectors. Route to exactly one verifier
   by the explicit wire version. Rejection by that verifier never falls back
   to another one. Reuse the frozen v1 corpus unchanged; new vectors should
   distinguish two repositories and two provider instances without code
   changes or Classifarr-specific defaults.
2. **Define and rehearse journal compatibility.** Keep v1 identifiers and
   signed evidence untouched. Define an explicit mapping from the existing
   v1 journal key to the same logical operation under the new contract, using
   independently pinned provider identity and target evidence, not a slug,
   a coincidental digest match, or a receipt's own trust claims. Preserve
   version-specific receipt hashes separately from the common custody
   identity. Unmatched or ambiguous legacy records block the affected
   write scope until reconciled; importer or reader success is never new
   write authority.
3. **Test one admission decision in a disposable journal.** Exercise old
   and new contenders through one serialized admission point before a
   stubbed registry effect. Identical retries return the same decision;
   changed attempts do not bypass it. Concurrent requests must not produce
   more than one admitted effect for the same logical operation. Already
   held, started, or uncertain work must not be reissued under a fresh key.
   Test process restart and rollback with retained and unresolved records.
   If an older writer cannot see a newer fence, keep it disabled on
   rollback until that fence is reconciled. No live writes in this slice.

Exit evidence: a checked-in wire/compatibility specification, a pinned
cross-runtime golden corpus, and one offline acceptance command that
proves the journal and admission behavior. Only then propose a separate,
explicitly approved rollout. Classifarr owns publisher evidence; an
independent downstream consumer is not required to run any acceptance tests.

The wire portion is now qualified offline. It includes a separate v2
schema, pinned cross-runtime vectors, and a reader that selects exactly
one verifier. A separate disposable SQLite rehearsal qualifies an explicit
identity crosswalk and one admission gate across the two receipt versions.
[V2 wire design](../architecture/classifarr-release-receipt-v2-design.md) ·
[V2 verification outcome](../architecture/classifarr-release-receipt-v2-outcome.md) ·
[SQLite custody outcome](../architecture/classifarr-release-receipt-shared-custody-outcome.md) ·
[PostgreSQL custody outcome](../architecture/classifarr-release-receipt-postgres-custody-outcome.md) ·
[Read-only cutover assessment](../architecture/classifarr-release-receipt-cutover-assessment-outcome.md) ·
[Provider receipt export](../architecture/classifarr-provider-receipt-export-outcome.md) ·
[Archived provider fixture](../architecture/classifarr-archived-receipt-fixture-outcome.md) ·
[Archived receipt and PostgreSQL journal](../architecture/classifarr-archived-receipt-journal-outcome.md) ·
[Local publisher handoff](../architecture/classifarr-single-publisher-handoff-outcome.md) ·
[Single-target publisher rehearsal](../architecture/classifarr-single-target-publisher-outcome.md) ·
[Single-target OCI registry rehearsal](../architecture/classifarr-single-target-registry-rehearsal-outcome.md) ·
[OCI referrer publication](../architecture/classifarr-oci-referrer-publication-outcome.md)

## Acceptance for the implementation follow-up

| Case | Required evidence |
| --- | --- |
| Existing v1 corpus and journal | Both existing verifiers retain the same v1 verdicts and hashes. An unknown version or wrong signature domain cannot fall back to v1. Upgrade and rollback leave existing signed bytes and unresolved state intact. |
| Provider and repository identity | Independent runtimes accept the same pinned canonical bytes and digests for two repositories with overlapping release IDs and a shared target. Reuse repository and release IDs in a second instance, and verify the instances remain distinct. Renames preserve identity; slug reuse does not. |
| Exact identity and scoped trust | Preserve adjacent large IDs and a bounded nondecimal ID; reject numeric wire IDs. Refuse a valid signature outside the enrolled instance, repository, target, or purpose, as well as wrong keys, modified bytes and orphaned phases. |
| Custody and replay | Exact authenticated replay returns the original disposition. Conflicting bytes, stale claims and concurrent v1/new-version attempts cannot admit a second write. Test held, terminal, and unresolved pre-existing operations. |
| Partial failure and observations | Keep verified Docker Hub evidence when native pull or GHCR fails, without masking workflow failure. Preserve the distinction between GHCR not acquiring custody and starting a write whose outcome is unknown. Same-digest reruns add no alias write or change sample. Missing original observations stay gaps; later counts do not backfill them. |

The implementation follow-up must document one offline acceptance
command, explicit expected outcomes, and a shared golden corpus checked by
independent runtimes. No credentials, external network, or live registry
writes are needed for that acceptance run. Registry pull counts remain
repository-wide observations, not per-release adoption.

## Separate rollout work

Adding or activating a production writer is separate from this decision.
Reuse existing qualification for the unchanged v1 alias path. For any
changed path, verify every applicable writer, durable write-ahead
custody, worker loss and lost acknowledgment, partial failure, and
forward-only recovery before an independently approved activation.
Storage and transport are implementation choices, not wire requirements.
This PR does not change publisher code, workflows, GitHub settings,
production schedules, or any downstream system. No paid service is needed.
