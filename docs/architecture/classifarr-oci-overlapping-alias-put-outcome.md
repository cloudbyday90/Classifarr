# Overlapping OCI alias writes outcome

On December 5, 2026, the disposable Linux amd64 fixture used Node 24.22.3,
Distribution 3.1.2 and PostgreSQL 18.6.
[Design](classifarr-oci-overlapping-alias-put-design.md) ·
[Pinned fixture images](classifarr-oci-admission-gateway-outcome.md)

| Check | Observed |
| --- | --- |
| Overlap | The first PUT completed authority and projection verification and waited at the barrier. The second PUT used the same credential and manifest and returned 201 with the exact digest. The gateway then acknowledged release while the first request was still held. |
| Refusal | The first PUT returned 503 without an authentication challenge after release. The publisher custody snapshot stayed the same, and a fresh authority read and projection check passed. |
| Registry and settlement | Distribution logged one `latest` PUT across all statuses, one 201, and one `latest` GET. The readback matched the submitted bytes, and the publisher settled the original job using their digest. |

The result covers two requests in one live gateway process. Separate cases
cover sequential duplicates. Durability across gateway exit remains a
separate property from the in-process permit check.

Run the local suite with `npm run test:local:protected-supervisor`. The focused
overlap case passed in about 15 seconds. All 25 related checks and 162 receipt
conformance checks passed. The runner removed its disposable containers and
anonymous volumes.

## Next recommendation

Disconnect the first client before dispatch while it waits at the barrier.
Require the gateway to confirm the response closed before releasing the
barrier. Verify that the same credential and permit can still dispatch one
exact retry, and use the registry count and readback to confirm the result.
