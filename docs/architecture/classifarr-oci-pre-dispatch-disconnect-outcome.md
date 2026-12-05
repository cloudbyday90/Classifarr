# OCI pre-dispatch client disconnect outcome

On December 5, 2026, the disposable Linux amd64 fixture used Node 24.22.3,
Distribution 3.1.2 and PostgreSQL 18.6.
[Design](classifarr-oci-pre-dispatch-disconnect-design.md) ·
[Pinned fixture images](classifarr-oci-admission-gateway-outcome.md)

| Check | Observed |
| --- | --- |
| Client cancellation | The original alias PUT passed the authority and projection checks and reached the live barrier. The test canceled the caller and observed `AbortError`. |
| Gateway decision | While the barrier was active, the gateway observed that exact server response close before completion. It released the barrier and reached the existing disconnect return before permit consumption or forwarding. |
| Retry and settlement | The authority and projection still matched, and custody retained the original permit. The same writer and manifest received 201 with the exact digest on retry. A duplicate returned 503. The exact bytes were read back and used to settle the job. |
| Registry counts | Distribution recorded one attempted and accepted alias PUT, attributable to the explicit retry. The canceled original and the duplicate made zero upstream writes. |

This covers a cancellation observed before dispatch in one gateway process.
A disconnect after registry acceptance has a different outcome and requires
its own rehearsal.

Run the local case with `npm run test:local:protected-supervisor`. The focused
case passed in about 15 seconds. All 36 related checks, including the registry
and staging-copy integrations, and 162 receipt conformance checks passed.
The runners removed the disposable containers and anonymous volumes.

## Next recommendation

Hold the gateway's client reply after Distribution accepts the alias PUT with
201. Disconnect that caller, verify the exact registry readback independently,
and verify that replay through the same gateway returns 503 with one total
upstream write attempt. This exercises the opposite side of the dispatch boundary.
