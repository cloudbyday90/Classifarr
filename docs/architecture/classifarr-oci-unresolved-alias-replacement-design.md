# OCI gateway replacement with an unresolved alias write

The [post-acceptance disconnect rehearsal](classifarr-oci-post-acceptance-disconnect-outcome.md)
verified replay refusal within the accepting gateway. This case exercises
replacement after that process exits, using the same disposable Distribution
registry, PostgreSQL admission authority and witnessed SQLite publisher state.

1. Reuse the accepted-alias disconnect case through the verified 201, exact
   digest, closed client response, and acknowledged skipped reply. Leave the
   alias `write_started`. Verify the original job and owner, the attempted
   flag, an empty receipt, and the exact publisher checkpoint.
2. Ask the durable coordinator to replace the active gateway before exit
   evidence exists. Require the existing generation to stay outstanding.
   Stop the gateway through the enrolled supervisor and verify that the
   listener has closed and the signed exit proof has been saved.
3. Race two coordinator reservations with that proof and the exact unresolved
   checkpoint. Require one grant for the next generation. Start a new gateway
   on the same loopback port with the original admission pin and projection.
   The new process must open its own read handles and report `target_held`.
4. Replay the exact alias PUT with each writer. Require 401 with a Bearer
   challenge for the retired credential and 503 with no challenge for the
   fresh credential. Use the successor's reader to retrieve the exact bytes
   and digest. Verify the live PostgreSQL and SQLite projection and inspect
   the exact unresolved job and checkpoint again.
5. Count Distribution requests across all gateway generations. Require one
   attempted and accepted alias PUT and one alias GET. The rehearsal ends
   with the original job still `write_started` and its receipt empty.

Reuse the existing reply barrier, actor deadlines, and bounded loopback
requests. The test uses an observed gateway shutdown and replacement inside
one disposable harness. Database restart and automatic settlement require
separate evidence.

## Options and recommendation

| Approach | Benefit | Cost |
| --- | --- | --- |
| Replay through the accepting gateway | Exercises the in-memory consumed permit | Leaves successor behavior unverified |
| Start a clean gateway with a synthesized checkpoint | Exercises startup cheaply | Leaves the signed exit and exact saved job unverified |
| Replace through authenticated exit and witnessed custody | Exercises the actual handoff and counts writes across generations | Adds one observer journal, a replacement process, and readback |

Use the authenticated replacement path. NIST's zero-trust guidance supports
scoping access to each protected resource and its current authorization.
SQLite isolation supports observing committed custody from separate read
connections. HTTP defines PUT idempotence by intended effect, so count
upstream attempts as well as comparing final state. W3C PROV Constraints
recommends consistent event ordering for related evidence. Sources verified
December 5, 2026.
[NIST SP 800-207](https://csrc.nist.gov/pubs/sp/800/207/final)
[SQLite isolation](https://www.sqlite.org/isolation.html)
[RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html)
[W3C PROV Constraints](https://www.w3.org/TR/prov-constraints/)
