# OCI client disconnect before alias dispatch

The [overlap rehearsal](classifarr-oci-overlapping-alias-put-outcome.md)
verified one dispatch when two callers shared a permit. This rehearsal
checks whether the original permit remains usable when a caller disconnects
while the protected gateway is still deciding whether to forward. The
disposable fixture uses the existing PostgreSQL authority, SQLite projection
and witnessed custody, and authenticated loopback Distribution registry.

1. Claim the exact alias job and send the enrolled manifest with the current
   writer credential. Arm the response close listener before acknowledging
   the one-shot barrier after the authority and projection checks.
2. Abort the client request only after the barrier is ready. Require the
   caller's own abort outcome and observe the same server response close
   before it finishes. Keep the normal request deadline and bounded body.
3. Release the still-active barrier only after the close is observed. Acknowledge
   success only when the same response reaches the gateway's existing
   disconnect return before it consumes the permit or calls Distribution.
   Barrier expiry, a normal response close, and unobserved cancellation each
   fail the rehearsal. Reuse the existing 1.5-second barrier budget.
4. Verify the exact authority projection and the full custody snapshot. Send
   the same manifest with the same credential and permit. Require 201 and the
   expected digest, a byte-exact readback and a refused duplicate before
   settlement. Settle from the observed bytes. Distribution must record one
   attempted alias PUT and one 201 across the entire case.

The fixture instruments one in-process response. The abort and the explicit
retry are test actions. Recovery following a disconnect after dispatch needs
different evidence.

## Options and recommendation

| Approach | Benefit | Cost |
| --- | --- | --- |
| Abort and check only the client result | Exercises the client API with little setup | Leaves gateway state and upstream attempts unknown |
| Observe a socket close and send a retry | Exercises separate connections | A timer or ordinary response completion can obscure the dispatch decision |
| Bind premature close and the pre-dispatch return to the same live request | Checks the ordering, permit reuse, and actual registry writes | Adds one bounded acknowledgement in the fixture |

Use the third option. Node.js distinguishes request cancellation from a
normal server response close. HTTP defines PUT idempotence in terms of
intended effect, so retain independent counts for attempted writes. W3C PROV
Constraints recommends a consistent timeline for related events, which
informs the ordered close, release and skip evidence. Sources verified
December 5, 2026.
[Node.js HTTP API](https://nodejs.org/download/release/latest-v24.x/docs/api/http.html)
[RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html)
[W3C PROV Constraints](https://www.w3.org/TR/prov-constraints/)
