# OCI publisher custody pause outcome

On December 5, 2026, the disposable Linux amd64 runner used Node 24.22.3,
Distribution 3.1.2 and PostgreSQL 18.6. [Design](classifarr-oci-custody-pause-design.md) ·
[Pinned fixture images](classifarr-oci-admission-gateway-outcome.md)

| Check | Observed |
| --- | --- |
| In-flight pause | An eligible `latest` PUT passed the PostgreSQL authority and exact SQLite projection checks. The publisher committed a pause before the gateway resumed the request. The live barrier acknowledged release, and the final checks returned 503 without an authentication challenge. |
| Custody and authority | Both witnessed SQLite heads advanced on pause and again on unpause. The active job, owner and exact permit matched the original custody state. A fresh broker read and local lookup verified the projection while custody was paused. |
| Exact retry | The original credential and permit returned 201 after unpause. Readback matched the submitted manifest bytes and digest. A duplicate returned 503, and the publisher settled the job using the verified readback. |
| Registry counts | Distribution recorded one attempted and accepted alias PUT, accounted for by the successful retry. The paused request and duplicate made zero upstream write attempts. |

The rehearsal covers one serialized request with a pause committed before the
final custody read. Changes after that read require their own synchronization
and evidence. The test uses the existing publisher and gateway checks through
private IPC in the disposable supervisor.

Run the supervisor integration tests locally with
`npm run test:local:protected-supervisor`. The focused pause case passed in
about 15 seconds. All 22 related checks and 162 receipt conformance checks
passed. The runner removed its disposable containers and anonymous volumes.

## Next recommendation

Withdraw the exact active permit while the publisher stays unpaused. Keep the
credential and projection valid, require 503 and zero upstream attempts, and
verify that a later write succeeds only with a newly authorized permit. This
isolates the final permit check from the pause flag.
