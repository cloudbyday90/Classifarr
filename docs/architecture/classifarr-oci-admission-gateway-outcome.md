# OCI admission authority gateway outcome

On December 5, 2026, the disposable Linux amd64 runner used these pinned images.

| Component | Image digest |
| --- | --- |
| Node 24.22.3 | `sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5` |
| Distribution 3.1.2 | `sha256:52b489ad8e6f40d1a676702e3ce398ec796ce38f08fbb786e1f324baa12d84b8` |
| PostgreSQL 18.6 | `sha256:d3e1620b530c944afa6e887d22eb899824da68e19c52024bf98f5220c88a65b2` |

[Design and tradeoffs](classifarr-oci-admission-gateway-design.md)

| Check | Observed |
| --- | --- |
| Database authentication | PostgreSQL required SCRAM on loopback. The bootstrap, submitter, and reader logins all refused an incorrect password. The gateway and projector used only the scoped socket. |
| Commit reply loss | The submitter reached the post-commit boundary and died before sending its normal result. The gateway returned 503 with the projection missing. A separate projector read the authority and rebuilt the exact row. |
| Live authority lookup | A gateway that had already forwarded successful reads refused forwarding while the PostgreSQL reader login was disabled. Restoring the login let the same gateway serve exact index bytes again. |
| Local conflict and restore | The gateway refused a conflicting row and a restored older projection. The projector preserved the conflicting row when asked to apply the event. An explicit restore and reapplication let exact reads resume. |
| Held effect | The publisher retained the same custody head and the same original index dispatch without a durable acknowledgement. Distribution counted four index GETs, three alias GETs, one attempted and accepted index PUT, and zero alias PUTs. |

The scope uses one authority event, one local projection, and a gateway that
already holds registry writes. The guarded path makes fresh reads of authority
evidence and never changes the projection inline. Disabling the reader login
tests real database access loss from the broker. The fixture leaves failover
and power loss for separate qualification.

Run the rehearsal with `npm run test:local:protected-supervisor` and the
pinned images. The credential rotation test also pauses an otherwise eligible
index PUT at the async check and verifies that the final credential decision
refuses the retired writer.

All 17 related integration checks passed. The focused SCRAM rehearsal passed
again in about 14 seconds. Receipt conformance passed 156 Node and six Python
checks. Disposable containers and volumes were removed.

## Next recommendation

Use an otherwise eligible disposable PUT to qualify the real broker and
dispatch permit together. Exercise a controlled authority or projection
change during the forwarding check, then verify the final decision and the
registry's attempted-write count. The existing case exercises authority loss
on reads while the original dispatch remains held.
