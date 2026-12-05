# OCI publisher custody pause during an eligible PUT

The [writer rotation rehearsal](classifarr-oci-writer-rotation-outcome.md)
verified the final credential check. Use a fresh disposable case to isolate
the final publisher custody check. Keep the same live writer credential,
enrolled alias, PostgreSQL admission, exact SQLite projection, and write
permit during the pause.

Reuse the one-shot barrier after the gateway's real authority and projection
checks. The root-owned fixture launch chooses the barrier operation. The
publisher actor applies `setPaused(true)` under its existing custody identity.
Read back the committed pause before releasing the gateway. Require the
gateway to acknowledge that the active barrier resumed normally. A timeout
also returns 503, so the response alone would leave the test inconclusive.
The normal release lets an unchanged request reach the existing final
credential and permit checks.

Require 503 without an authentication challenge. Verify both witnessed SQLite
heads advanced together and the job, owner and permit match the pre-pause
snapshot. Verify the projection against a fresh authority read. Unpause
through the same service, observe another head advance, and retry the exact
bytes with the original credential and permit. Verify 201, exact readback,
and duplicate refusal. Distribution must observe one attempted and accepted
alias PUT, accounted for by the successful retry. The barrier remains scoped
to one alias PUT, with the existing process and request deadlines.

## Options and recommendation

| Approach | Benefit | Cost |
| --- | --- | --- |
| Pause before sending the request | Exercises normal paused-state refusal | Leaves the final in-flight check untested |
| Change a mocked snapshot during a callback | Isolates the predicate quickly | Leaves the separate SQLite reader and registry effects unverified |
| Pause custody through its existing owner after verification | Tests the committed pause, exact permit and registry count together | Adds one disposable fixture run and requires a positive barrier acknowledgement |

Use the third option. SQLite documents visibility of committed updates across
connections. NIST describes dynamic policy enforcement at protected resources,
and RFC 9110 provides the temporary unavailability response. W3C PROV's
activity and generation concepts help distinguish a saved pause transition
from the later forwarding decision. Sources verified December 5, 2026.
[SQLite isolation](https://www.sqlite.org/isolation.html)
[NIST SP 800-207A](https://csrc.nist.gov/pubs/sp/800/207/A/final)
[RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.6.4)
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/)

This covers a committed pause before the final live custody read. A separate
case is needed to qualify revocation of the grant or exact permit while
custody remains unpaused.
