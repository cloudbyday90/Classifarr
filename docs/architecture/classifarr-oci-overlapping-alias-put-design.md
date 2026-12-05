# Overlapping OCI alias writes under one permit

The [permit withdrawal rehearsal](classifarr-oci-permit-withdrawal-outcome.md)
verified a withdrawn permit and a sequential duplicate. This rehearsal uses
two requests with the same `latest` target, credential, content type and
manifest bytes under one valid permit. It uses the existing disposable
Linux supervisor, PostgreSQL authority, SQLite custody and projection, and
authenticated loopback Distribution registry.

## Expected ordering

1. Commit and project the enrolled authority. Claim the exact job and start
   its write so the unpaused publisher exposes the permit.
2. Send the first PUT and wait for the gateway's one-shot barrier signal
   after both the PostgreSQL authority and local projection checks. Fail if
   the request completes before the signal.
3. Send the second PUT through the same gateway with the same inputs. Require
   201 and the expected digest before asking the gateway to release the first
   request. Require positive acknowledgement that the live barrier resumed.
   An expired barrier also yields 503, so a refusal without acknowledgement
   would be inconclusive.
4. Require 503 without an authentication challenge for the first request.
   Verify that the custody snapshot and exact authority projection still
   qualify. Read the alias back through the gateway and compare the exact
   manifest bytes. Settle the original job using the observed digest.
5. Independently count requests to the alias in Distribution's logs across
   all response statuses. Require one logged PUT and one 201, along with one
   exact alias readback. A final tag value alone would leave the count unknown.

The barrier is limited to one alias PUT and uses the existing 1.5-second
deadline. The requests are sequenced by the barrier and its acknowledgement.
A lost reply or expired barrier fails the run. The fixture exercises one live
gateway process and its local permit tracking. Crash and replacement behavior
require their own evidence.

## Options and recommendation

| Approach | Benefit | Cost |
| --- | --- | --- |
| Issue a duplicate after the first response | Exercises replay with simple sequencing | Misses the in-flight contender |
| Start both requests together | Exercises parallel callers | Response counts alone leave the actual overlap uncertain |
| Hold the first request and acknowledge its release after the second completes | Establishes the order and measures each upstream attempt | Adds a bounded fixture synchronization point |

Use the third option. RFC 9110 defines PUT idempotence in terms of intended
effect and allows separate side effects per request, so compare readback and
request counts. OCI defines the successful manifest response and digest. W3C
PROV Constraints recommends a consistent timeline for related events, which
informs recording the barrier signal, winning response and release in order.
Sources verified December 5, 2026.
[RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html)
[OCI Distribution Specification](https://github.com/opencontainers/distribution-spec/blob/main/spec.md?plain=1)
[W3C PROV Constraints](https://www.w3.org/TR/prov-constraints/)
