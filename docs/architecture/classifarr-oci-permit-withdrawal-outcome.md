# OCI alias permit withdrawal outcome

On December 5, 2026, both cases used disposable Linux amd64 fixtures with Node
24.22.3, Distribution 3.1.2, and PostgreSQL 18.6.
[Design](classifarr-oci-permit-withdrawal-design.md) ·
[Pinned fixture images](classifarr-oci-admission-gateway-outcome.md)

| Check | Observed |
| --- | --- |
| In-flight withdrawal | The genuine `latest` PUT passed the authority and projection checks. The publisher held the exact attempted job with its saved owner and the witnessed SQLite head advanced. Custody stayed unpaused and the permit disappeared. The gateway acknowledged resuming the active barrier. |
| Refusal and replay | The original request and an exact retry returned 503 without an authentication challenge. The same job stayed held with an empty receipt through admission and claim replay. A fresh broker read and local lookup confirmed the projection. Distribution counted zero attempted and accepted alias PUTs. |
| Fresh positive control | A separate fixture refused the same request before issuance and accepted it after claim and write-start. The successful PUT returned 201, and the reader obtained the exact manifest bytes and digest. The duplicate returned 503 before settlement. Distribution counted one attempted and accepted alias PUT. |

The withdrawal case covers a hold committed before the final live permit read.
The positive control establishes that a fresh permit authorizes an exact write
in its own lineage. Resolving a previously held alias would require separate
recovery evidence.

Run the local suite with `npm run test:local:protected-supervisor`. Both focused
cases passed in about 29 seconds combined. All 24 related checks and 162
receipt conformance checks passed. The runner removed the disposable
containers and anonymous volumes.

## Next recommendation

Exercise two overlapping identical alias PUTs under one valid permit. Pause
the first at the existing barrier, let the second complete, then release the
first. Require one 201, one 503, one attempted and accepted upstream PUT, and
an exact readback. This extends duplicate coverage to an in-flight competitor.
