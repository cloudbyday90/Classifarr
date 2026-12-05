# OCI custody completion observer loss design

The [controller loss rehearsal](classifarr-oci-custody-completion-outcome.md)
proved that a signed admission receipt survives the controller that consumes
it. This follow-up tests the process that produces the receipt, using two
independent runs of the protected Distribution fixture. Each run starts with
fresh custody, a distinct observer key, and an empty receipt journal.

The observer checks the pending checkpoint and exact alias absence before
admission. The fixture independently verifies that the writer committed one
queued job and died before acknowledging it. Place the first observer stop
after its own post-commit verification, before the journal insert. Place the
second after the journal insert has committed and the save routine has reopened
and verified the row, before the normal acknowledgement. Each stop sends only
the test boundary. The runner sends `SIGKILL` to the original process handle,
waits for close with that signal, and checks for the absence of a normal reply.

| Case | Required evidence |
| --- | --- |
| Observer dies before insert | A separate read-only process finds the journal empty. Fresh controllers refuse recovery despite the exact queued job and agreeing current heads. The checkpoint stays pending and the live gateway refuses authenticated reads and a repeated index PUT. |
| Observer dies after commit | Fresh controllers use only sealed launch data and durable records. One advances the checkpoint under the existing compare-and-set. Exact index reads resume and the original index dispatch remains held. |

Keep each registry isolated and count its manifest requests separately. SQLite,
the pinned signer, the checkpoint, and the signed request remain the recovery
inputs. The test message establishes timing for the harness. In both cases,
the gateway must hold the original uncertain registry effect without forwarding
another index or alias write. The existing deadlines, custody access and
journal permissions apply to both runs.

## Options and recommendation

| Approach | Benefit | Cost |
| --- | --- | --- |
| Drop the observer's reply | Exercises acknowledgement handling cheaply | The observer can still run or save a receipt later |
| Reuse one fixture after killing the observer before insert | Reuses setup and image loading | A replacement that signs from the advanced pair would blur the evidence gap |
| Kill the observer in two fresh fixtures | Establishes independent before and after outcomes with the actual journal and gateway | Starts a second disposable registry and runner |

Use independent fixtures, explicit barriers, verified process death, and
recovery from the journal. SQLite documents the rollback-journal commit point
and the `EXTRA` synchronization used by this store. Node distinguishes message
delivery from process exit and stream closure. W3C PROV distinguishes producing
evidence from its later use, which maps here to the saved statement and the
controller's read. Sources verified December 5, 2026.
[SQLite atomic commit](https://sqlite.org/atomiccommit.html)
[SQLite synchronization](https://sqlite.org/pragma.html#pragma_synchronous)
[Node.js child process](https://nodejs.org/download/release/latest-v24.x/docs/api/child_process.html)
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/)

The rehearsal covers process loss outside the SQLite commit and one serialized
admission with custody stable through finalization. The pre-insert hold is a
safe outcome. Recovery at that boundary would need independent evidence that
survived the observer and binds to this particular custody commit.
