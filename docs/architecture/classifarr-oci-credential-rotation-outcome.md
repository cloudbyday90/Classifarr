# OCI credential rotation rehearsal outcome

On December 4, 2026, distinct Node 24.22.3 processes exercised disposable
writer and recovery credentials against a loopback gateway. The backend ran
the pinned Distribution 3.1.2 image with native bcrypt-based authentication.
[Design and tradeoffs](classifarr-oci-credential-rotation-design.md)

| Check | Observed |
| --- | --- |
| Revocation before forwarding | The existing writer completed one enrolled index PUT. A second request from the same process reached the pre-forward barrier before rotation. It then received 401, as did a new request using the retired credential. Distribution received no additional PUT from either gateway denial. |
| Read-only recovery | The distinct recovery identity received 403 for the same valid PUT. It fetched the exact index and proof and reconciled the committed acknowledgement. The gateway counted zero PUT attempts during recovery. The alias received its first PUT during explicit promotion by the replacement writer. |
| Protected backend | Direct requests using either role credential or anonymous access were refused by Distribution. The gateway used its separate credential on the upstream connection. |
| Already forwarded | Distribution accepted the old writer's PUT before rotation. The fixture dropped the acknowledged response at the gateway. The recovery identity saw the resulting index, but the journal had no durable acknowledgement. One compatibility PUT reached Distribution and zero alias writes followed. |

The fixture used loopback HTTP, private IPC and in-memory disposable role
credentials. The native authentication file contained only a temporary bcrypt
verifier. The authorization check governs new forwarding decisions. The
rehearsal supplies no evidence about revocation latency at a hosted registry.

The receipt gate passed 156 Node checks and six Python checks. All 17 loopback
integration cases passed across the credential, journal, referrer, single-target
registry and staged-copy suites. The disposable registries were removed.

## Next recommendation

Rehearse replacement of the gateway itself. Keep the endpoint closed until
the new gateway can verify the current writer authorization and the existing
journal. Exercise an older gateway configuration, a journal mismatch and a
restart while a dispatch remains unresolved.
