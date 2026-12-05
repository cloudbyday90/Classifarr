# OCI exit observer loss rehearsal design

Reviewed December 4, 2026. The [predecessor exit rehearsal](classifarr-oci-predecessor-exit-outcome.md)
qualified restart after the independent observer saved the exact gateway's
signed exit. This rehearsal targets the interval between the observer signing
that exit and submitting the proof to durable custody.

## Recommendation

Prepare one enrolled gateway, a real Distribution registry and disposable
SQLite custody. Hold the return of an index PUT that Distribution has accepted.
Kill the issuing coordinator, then have the observer close and reap its exact
gateway. The observer signs the clean `close` result and pauses before calling
the authority writer. It reports only that it reached the test barrier. Kill
the observer through its original process handle and allow the existing
timeouts to bound startup and shutdown. [Node.js child process events](https://nodejs.org/download/release/latest-v24.x/docs/api/child_process.html)

Check that the original listener refuses connections, the two custody heads
retain their exact values and the pinned observation still lacks a signature.
Start two fresh coordinators through the existing recovery path and require
both to report the same outstanding owner without a listener or credentials.
The test interrupts before the SQLite transaction begins. A crash during SQLite
commit is a separate failure point. [SQLite atomic commit](https://sqlite.org/atomiccommit.html)

Independently verify that the accepted index remains readable at Distribution.
The dispatch still needs its original durable acknowledgement. Require one
observed index PUT, zero alias PUTs and refusal to reconcile the held dispatch.
The provenance of the exit observation and that of the remote write are
separate, consistent with the W3C model of activity and evidence.
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/)

## Supervisor options

| Option | Benefit | Cost |
| --- | --- | --- |
| Keep the single witnessed observation | Simple trust model. Recovery requires a committed signature for the outstanding owner. | Loss before the signature commit can leave the target held indefinitely. |
| Enroll a separately administered parent with a protected key and an independent durable observation journal | The observer can replay an already committed, exact observation if authority was unavailable. | Requires separate process and key custody, atomic journal readback, and a service manager whose lifecycle and access controls have been qualified. Loss before that journal commits still leaves a hold. |
| Infer a clean exit from an unused port, elapsed time, or a missing PID | Requires no observation service. | Those observations do not identify the enrolled child or prove its exit result. |

Retain the existing fail-closed recovery. If separation is qualified next, place
the enrolled parent in its own service and security context. Pin its verification
key in authority enrollment and give the coordinator read-only access to the
signed journal evidence. A service manager can scope stop and restart to a
service's process group and credentials. Its generic status alone cannot match
an exit to the enrolled grant. The current rehearsal uses a trusted local
fixture account. [systemd process lifecycle](https://www.freedesktop.org/software/systemd/man/latest/systemd.kill.html),
[systemd service credentials](https://www.freedesktop.org/software/systemd/man/262/systemd.exec.html)
