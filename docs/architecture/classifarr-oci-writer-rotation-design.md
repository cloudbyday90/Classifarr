# OCI writer rotation during an eligible PUT

The [alias PUT race rehearsal](classifarr-oci-admission-put-race-outcome.md)
verified a projection change before comparison. This follow-up uses the same
real PostgreSQL admission, SQLite projection, and eligible `latest` permit.
Use a fresh disposable registry and preserve the previous projection and
held-dispatch exercises as separate cases.

Enable a one-shot barrier through the root-owned rehearsal launch. It pauses
only the first eligible `PUT manifests/latest` whose real authority lookup
and projection comparison succeeded. The supervisor relays one rotation
command over its private process channel. The gateway replaces its credential
before resuming the existing final credential and permit checks. The old
request must return 401 with a Bearer challenge. Deadline, shutdown, or
controller disconnect release the paused request with a refusal. The launcher
keeps both credentials in memory for the test.

Observe the same live permit and exact projection after refusal. A new
request with the old credential must also fail. Retry the original bytes
with the replacement credential and require 201 with the exact digest and
independent GET readback. Deny a duplicate via the used permit. Distribution
must count one attempted and accepted alias PUT in total, accounted for by the
successful retry. The fixture retains existing network and process bounds.

## Options and recommendation

| Approach | Benefit | Cost |
| --- | --- | --- |
| Rotate before the request starts | Checks that a retired credential is refused | Leaves the in-flight decision untested |
| Simulate a credential check after a mocked lookup | Checks ordering with simple setup | Does not establish the protected process behavior after real admission |
| Pause after real admission and rotate inside the same gateway | Proves that final credential enforcement rejects an already eligible request | Adds a bounded fixture barrier and another disposable registry run |

Use the third option with the existing job-bound permit and exact projection
comparison. NIST describes the enforcement point as responsible for enabling
and terminating access. RFC 9110 requires an authentication challenge on a
401 response. W3C PROV's invalidation model informs the distinction between
the retired credential and the admission evidence that the retry still uses.
Sources verified December 5, 2026.
[NIST SP 800-207](https://www.nist.gov/publications/zero-trust-architecture)
[RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.2)
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/)

This case exercises credential rotation before final dispatch in one process.
Revoking a database grant or changing a projection after its successful read
has a separate consistency boundary.
