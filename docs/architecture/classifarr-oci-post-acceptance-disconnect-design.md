# OCI client disconnect after alias acceptance

The [pre-dispatch disconnect rehearsal](classifarr-oci-pre-dispatch-disconnect-outcome.md)
showed when a permit remains usable. This case exercises the other side of
the registry exchange in the same disposable Linux supervisor, using the
existing PostgreSQL authority, SQLite custody and projection, and authenticated
loopback Distribution registry.

1. Claim the exact job and send its enrolled alias manifest with the current
   writer credential. Verify authority and projection through the normal
   dispatch path.
2. Pause only the enrolled alias PUT after Distribution returns 201 and the
   exact digest, while the downstream response is still unsent. Arm the close
   listener on that response before signalling readiness. Reuse the existing
   one-shot barrier and its 1.5-second budget.
3. Cancel the first client and require its own `AbortError`. Require the
   gateway to observe the same response close before completion, release the
   active barrier, and confirm that it skipped the reply. Expiry or a normal
   close fails the rehearsal.
4. Verify the authority and projection again. The exact publisher custody
   should still show `write_started` with the original permit and owner.
   Read the alias back on a separate connection with the reader credential
   and compare the exact manifest bytes. Replay the identical PUT with the
   original writer and require 503 without an authentication challenge before
   settling from the verified readback.
5. Count Distribution requests to `latest` independently of the gateway.
   Require one attempted PUT across all statuses, one 201, and one GET.

This tests permit consumption within one gateway process. The publisher
retains the attempted job until explicit settlement, and the gateway keeps
its consumed permit in memory. Replacement and recovery require separate
evidence.

## Options and recommendation

| Approach | Benefit | Cost |
| --- | --- | --- |
| Interrupt the connection on a timer | Easy to arrange | Leaves the relationship to registry acceptance unknown |
| Observe only the final alias | Confirms the saved value | Identical writes can produce the same value, so the attempt count stays unknown |
| Acknowledge the exact accepted write before disconnecting | Establishes acceptance, the lost reply, and replay refusal in order | Requires a bounded barrier and a separate readback |

Use the acknowledged post-acceptance barrier, verify the manifest over a
separate connection, and count registry requests before claiming a single
write. OCI defines the manifest PUT response and digest. RFC 9110 separates
PUT's intended effect from per-request side effects. Node.js distinguishes
sending a response from confirming delivery. W3C PROV Constraints recommends
a consistent timeline for related events. Sources verified December 5, 2026.
[OCI Distribution Specification](https://github.com/opencontainers/distribution-spec/blob/main/spec.md?plain=1)
[RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html)
[Node.js HTTP API](https://nodejs.org/download/release/latest-v24.x/docs/api/http.html)
[W3C PROV Constraints](https://www.w3.org/TR/prov-constraints/)
