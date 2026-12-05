# OCI post-acceptance client disconnect outcome

On December 5, 2026, the disposable Linux amd64 fixture used Node 24.22.3,
Distribution 3.1.2 and PostgreSQL 18.6.
[Design](classifarr-oci-post-acceptance-disconnect-design.md) ·
[Pinned fixture images](classifarr-oci-admission-gateway-outcome.md)

| Check | Observed |
| --- | --- |
| Acceptance | Distribution returned 201 with the enrolled manifest digest. The gateway then signalled its barrier while the downstream response was unsent. |
| Lost reply | The client aborted. The gateway observed that exact response close before completion and acknowledged both releasing the live barrier and skipping the reply. The caller received `AbortError`. |
| Readback and replay | The authority and projection still matched, and the publisher still recorded the original job as `write_started` with the same owner. A separate reader connection obtained the exact manifest. Replay with the original writer and bytes returned 503 without an authentication challenge before settlement. |
| Registry counts | Distribution logged one attempted `latest` PUT, one 201, and one `latest` GET. The publisher settled the original job from the independently observed digest. |

The replay check covers the gateway that forwarded the original request and
still retained its in-memory dispatch record. The publisher retained the
attempted job until explicit settlement.

Run the local suite with `npm run test:local:protected-supervisor`. Both client
disconnect cases passed in about 30 seconds combined. All 37 related checks,
including the registry and staging-copy integrations, and 162 receipt
conformance checks passed. The runners removed their disposable containers
and anonymous volumes.

## Next recommendation

Replace the gateway while the accepted alias job is still `write_started`.
Use the existing authenticated supervisor exit and coordinator replacement.
Require the successor to start held, return 401 for the retired credential
and 503 for a replay with its fresh writer, and return the exact manifest to
its reader. Keep the original job unresolved and require one total upstream
alias PUT.
