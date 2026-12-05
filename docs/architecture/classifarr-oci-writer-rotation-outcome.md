# OCI writer rotation outcome

On December 5, 2026, the disposable Linux amd64 runner used Node 24.22.3,
Distribution 3.1.2 and PostgreSQL 18.6. [Design](classifarr-oci-writer-rotation-design.md) ·
[Pinned fixture images](classifarr-oci-admission-gateway-outcome.md)

| Check | Observed |
| --- | --- |
| In-flight rotation | The genuine alias PUT cleared the authority and projection checks. The protected gateway replaced its writer credential before releasing the request to the final checks. The request returned 401 with a Bearer challenge. |
| Permit and projection | A separate request with the old credential also returned 401. Publisher custody and its exact write permit matched the pre-rotation state. A fresh broker read and local lookup verified the projection was still current. |
| Replacement | The same bytes and permit received 201 with the replacement credential. The reader obtained the exact bytes and digest through the gateway, which then refused a duplicate. The publisher settled the job using the readback. |
| Registry counts | Distribution counted one attempted and accepted alias PUT, accounted for by the replacement request. The retired requests and duplicate made zero upstream write attempts. The held-dispatch and projection-race cases ran separately. |

The fixture exercises one live gateway and a serialized rotation over private
IPC. The replacement credential is returned through a transient reply. If
that reply is lost after rotation, the old credential stays revoked and the
caller may need another way to obtain a valid replacement. The scope ends at
the final credential and permit checks before dispatch.

Run the local case with `npm run test:local:protected-supervisor`. The focused
case passed in about 15 seconds. All 21 related checks and 162 receipt
conformance checks passed. The runner removed its disposable containers and
anonymous volumes.

## Next recommendation

Pause the publisher's live custody after the same authority and projection
checks, with the credential and enrolled job still valid. Require 503 and
zero upstream attempts. Unpause through the existing custody API and verify
one successful retry with the same credential and permit. This isolates the
final custody decision from credential rotation.
