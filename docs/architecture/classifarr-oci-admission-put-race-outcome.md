# OCI admission PUT race outcome

On December 5, 2026, the disposable Linux amd64 runner used Node 24.22.3,
Distribution 3.1.2, and PostgreSQL 18.6 with the repository's pinned images.
[Design](classifarr-oci-admission-put-race-design.md) ·
[Fixture image digests](classifarr-oci-admission-gateway-outcome.md)

| Check | Observed |
| --- | --- |
| Eligibility | The predecessor published the version and attestation. Its compatibility-index worker lost the reply. Read-only recovery verified the durable drain and exact registry bytes before settling it. The successor started ready, then the publisher obtained the genuine permit for the enrolled alias job. |
| Projection race | The broker paused after verifying the committed PostgreSQL admission and before sending its reply. The projector changed the local head. The in-flight PUT returned 503 with the exact publisher permit intact. A projection attempt preserved the conflicting row. |
| Positive control | After an explicit restore and rebuild, the same bytes and permit received 201. The gateway read back the exact bytes and digest. A duplicate PUT returned 503, then the publisher settled the job with its readback. |
| Registry observations | Distribution counted one attempted and accepted alias PUT, matching the positive control. It counted one accepted index PUT and three index GETs for discovery and reconciliation. The existing held-dispatch scenario remained independent. |

The gateway also refuses a permit for a different job even when the reference
is `latest`. The live rehearsal uses one scoped broker read at the barrier and
a real SQLite projection change before the gateway compares it. The harness
has one active request during the barrier. The publisher still owns the local
dispatch permit. PostgreSQL admission supplies the separate proof tied to that
job.

Run the case with `npm run test:local:protected-supervisor`. The exercise
covers a change before the projection is read. SQLite, PostgreSQL and the
registry can still change independently after the comparison. The current
gateway rechecks credentials and the live permit before sending.

The eligible PUT case passed in about 15 seconds. All 19 related test checks
and 162 receipt conformance checks passed. The runner removed its disposable
containers and anonymous volumes.

## Next recommendation

Pause an eligible PUT after the real broker and projection checks pass.
Rotate the writer before the final credential and permit checks. Verify 401,
zero upstream attempts, and one exact retry with the replacement credential.
A later projection change needs a separate revocation boundary.
