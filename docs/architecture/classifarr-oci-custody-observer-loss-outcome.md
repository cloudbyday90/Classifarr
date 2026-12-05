# OCI custody completion observer loss outcome

On December 5, 2026, two independent disposable Linux amd64 fixtures used
Node 24.22.3 from
`sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5`
and authenticated Distribution 3.1.2 from
`sha256:52b489ad8e6f40d1a676702e3ce398ec796ce38f08fbb786e1f324baa12d84b8`.
[Design and tradeoffs](classifarr-oci-custody-observer-loss-design.md)

| Boundary | Durable state after `SIGKILL` | Fresh controller and gateway outcome |
| --- | --- | --- |
| After verifying admission, before inserting the receipt | Both custody heads reflected the admission. The queue held one exact alias job. The journal existed and was empty. | Both recovery attempts refused. An independent check still found an empty journal afterward. Authenticated index and alias GETs and a repeated index PUT returned 503. The fixture ended with the checkpoint pending. |
| After committing and rereading the receipt, before the normal reply | The signed receipt was retained and the checkpoint was pending. | The next controller reached finalization using the receipt and was killed there. Two more fresh controllers verified the receipt. Exactly one advanced the checkpoint, and the gateway served the exact index bytes. |

Each runner confirmed that the original observer exited by `SIGKILL` after its
test barrier without a normal acknowledgement. Fresh controllers received only
the sealed launch path. The post-commit case still refused a wrong observer
key, a different pending checkpoint, a pair restored to an older generation,
and attempts against an already-current checkpoint.

Each registry counted one attempted and accepted index PUT and zero alias
PUTs. The pre-insert fixture counted three index GETs and two alias GETs before
the hold. The post-commit fixture counted seven and five respectively, including
the successful reads after recovery and restore. Both retained the original
unacknowledged index dispatch and the same single queued alias job.

The focused tests passed in 14 and 16 seconds. Run them with
`npm run test:local:protected-supervisor` using the pinned images. These are
process-loss tests at two boundaries outside the SQLite commit, with the
custody writers idle during finalization.

All 27 related integration tests passed. Receipt conformance passed 156 Node
and six Python checks. Both protected fixtures removed their test containers
and volumes.

## Next recommendation

Inventory which records survive pre-insert loss and who can write or restore
each one. Compare the pending-before-commit state, the committed pair with an
empty journal, and a coherent older restore through a read-only verifier. The
current SQLite witness shares the coordinator's write authority and stores
the resulting head. Use the inventory to define what an independently
retained witness must prove before it can authorize any recovery.
