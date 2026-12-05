# OCI supervisor exit journal outcome

On December 4, 2026, a disposable Linux amd64 container ran Node 24.22.3 from
the repository's pinned Node image index
`sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5`.
The fixture used a read-only source mount, a disposable journal volume and no
external network. [Design and tradeoffs](classifarr-oci-supervisor-exit-journal-design.md)

| Check | Observed |
| --- | --- |
| Service identities | The supervisor, gateway and coordinator ran as distinct Linux UIDs with zero permitted, effective or ambient capabilities after initialization. The gateway and coordinator could not read the signing key, open the journal for writing or create files beside it. The supervisor could not read authority custody. |
| Exact launch | The supervisor refused a launch binding that paired the original grant with another valid observation. The gateway confirmed the binding in the trusted fixture before the supervisor accepted readiness. |
| Local evidence encoding | The older encoder collapsed numeric and Boolean fields because it only supported the public receipt's string, object and null values. The new local encoding preserves both types and arrays. Tests verify that a changed pause flag invalidates a grant and the observed generation retains its numeric value. |
| Interrupted handoff | The supervisor closed and reaped its exact child, saved and reverified the journal proof, then was killed before authority imported it. Missing, empty and other-grant journals could not release generation 1. Two fresh coordinators raced on the correct journal and exactly one reserved generation 2. Replaying generation 1 left generation 2 outstanding. |

The isolation fixture uses a synthetic loopback gateway. The Distribution suite
checks the separate registry acknowledgement and write-hold behavior. The
qualified handoff survives loss of the supervisor process with its journal
volume intact.

All 25 integration cases passed, along with 156 Node and six Python receipt
conformance checks. The isolated identity case is available through
`npm run test:local:supervisor-exit-journal` with the pinned image cached locally.

## Next recommendation

Run the real credential-bearing gateway and Distribution behind the same Linux
identity boundary. Give the gateway read-only custody access and keep the
signing key and journal outside its identity. Interrupt handoff after an
accepted registry write and prove that the journal can recover gateway ownership
while the dispatch stays held pending its separate durable acknowledgement.
