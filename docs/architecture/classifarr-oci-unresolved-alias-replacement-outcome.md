# OCI unresolved alias replacement outcome

On December 5, 2026, the disposable Linux amd64 fixture used Node 24.22.3,
Distribution 3.1.2 and PostgreSQL 18.6.
[Design](classifarr-oci-unresolved-alias-replacement-design.md) ·
[Pinned fixture images](classifarr-oci-admission-gateway-outcome.md)

| Check | Observed |
| --- | --- |
| Accepted write with a lost reply | Generation 2 received 201 and the exact digest from Distribution. The client disconnected before its reply, and the live barrier acknowledged skipping that reply. |
| Authenticated replacement | The coordinator kept generation 2 outstanding before the signed exit proof existed. After the supervisor saved the proof and the listener closed, exactly one contender obtained generation 3 with the exact unresolved checkpoint. |
| Fresh gateway access | Generation 3 started held on the same loopback port. The retired writer received 401 with a Bearer challenge. The fresh writer received 503 without a challenge. The fresh reader received the exact manifest bytes and digest, and the existing authority and projection verified. |
| Custody and counts | The same job and owner remained `write_started`, with the attempted flag set and an empty receipt. The exact checkpoint stayed the same. Distribution recorded one attempted alias PUT, one 201, and one alias GET. |

The replacement derives its hold from witnessed publisher state and the
fresh coordinator grant. That state still requires a separate decision before
settlement or a further write.

Run the local suite with `npm run test:local:protected-supervisor`. The focused
replacement case passed in about 18 seconds. All 38 related checks, including
the coordinator restart, registry and staging-copy integrations, and 162
receipt conformance checks passed. The runners removed their disposable
containers and anonymous volumes.

## Next recommendation

Temporarily deny the disposable PostgreSQL authority reader access after the
replacement starts held. Verify the current reader receives 503 and causes
zero upstream reads during the outage. Restore access and require exact
readback, continued refusal of write replay, and the same unresolved job with
one total upstream alias PUT.
