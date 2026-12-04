# Classifarr local publisher handoff outcome

December 4, 2026. The [local handoff design](classifarr-single-publisher-handoff-design.md)
implements the first executable slice of [PR #602](https://github.com/cloudbyday90/Classifarr/pull/602).
Run the rehearsal through `npm run test:tooling:release-receipts`.

## What the rehearsal verifies

- Two independently enrolled source repositories use the same worker and queue
  for version tags, attestations and `latest`. Every registry effect follows
  a committed provider permit and requires a separate exact readback.
- Signed requests are admitted once. Two Node processes racing for the same
  bytes produce one intake and one owner. A conflicting request cannot replace
  the saved bytes. Repositories cannot enroll overlapping destinations.
- The worker checks the staged multi-platform OCI graph and original signed
  build evidence. An identical image signed under the wrong repository does
  not authorize the operation. Before attesting or promoting, each registry
  must still return the expected prerequisite digests.
- A process exit before a permit preserves queued work. An exit after a
  permit holds the target. Pause survives reopening SQLite and prevents new
  permits. A verified Hub result survives a lost or prevented GHCR write.
- A missing witness, an earlier queue snapshot, and a divergent queue
  advanced by the same number of transitions all prevent the store from
  opening with the current witness.

SQLite was exercised on disk with separate Node processes. The staged image
and attestations used real fixture bytes and Ed25519 signatures. Docker Hub
and GHCR results came from in-memory test adapters, including a mutation
followed by a lost reply. The witness detects a queue-only rollback while
the separately held witness remains current. Hosted drain, provider
permissions and a joint restore of both files are outside that evidence.

The receipt gate passed 133 Node tests and six Python tests. The staging-copy
regression suite passed nine tests on disposable loopback registries. The
dependency tooling suite passed 321 checks and skipped one Linux-only check
on Windows.

## Draft PR #602 enrollment update

The [request and enrollment contract](classifarr-publisher-enrollment-contract.md)
adds the proposal's versioned request description and two example enrollments.
The same worker settled requests for both enrolled repositories and retained
the exact signed intake bytes with each verified provider status. Requests
for the other repository's target, an unenrolled repository, a changed
workflow revision, or a different artifact digest were refused before any
queue record or registry call. The receipt gate passed 135 Node checks and
six Python checks with these cases.

The proposed provider-neutral JSON Schema at PR head `abd27740` passed
Draft 2020-12 meta-schema validation and 13 request-shape checks, including
both structurally valid cross-target cases. The signed paired-registry worker
still accepts only its existing envelope. The draft's single-target worker
and its own durable receipts remain to be qualified.
[JSON Schema validation vocabulary](https://json-schema.org/draft/2020-12/json-schema-validation)

## Next step

For the draft contract, define the trusted source and operation identity for
one target. Rehearse two independent enrollments against disposable targets
with one durable receipt per effect and both cross-target denials. Use the
completed archive and journal rehearsal to guide the separate read-only
inventory of hosted grants and outstanding work.
[Archived journal outcome](classifarr-archived-receipt-journal-outcome.md)
