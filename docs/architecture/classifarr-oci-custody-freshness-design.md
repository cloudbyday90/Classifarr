# OCI custody freshness checkpoint design

Reviewed December 5, 2026. The [one-sided restore rehearsal](classifarr-oci-custody-restore-outcome.md)
qualified a live gateway with one stale SQLite member. Two copies from the
same older generation can agree with each other. This slice adds an independent
freshness check to the disposable successor gateway.

## Recommendation

Put a small SQLite checkpoint on a separate fixture volume. A distinct Linux
identity owns the directory and checkpoint. The publisher and gateway can read
the scoped evidence. Only the checkpoint identity can advance it. Pin the
checkpoint's file identity and publisher registry, lineage and enrollment in
the trusted launch. Check the checkpoint against the live publisher head at
startup, admission and forwarding. Missing evidence or a mismatched head
holds the request. This uses the rollback-resistance principle of retaining
trusted state outside the inputs being checked.
[The Update Framework specification](https://theupdateframework.github.io/specification/latest/index.html) ·
[SQLite atomic commit](https://sqlite.org/atomiccommit.html)

Arm the checkpoint before the covered alias admission. Advance its sequence
and persist a pending record pinned to the exact signed request and original
held dispatch. The gateway refuses all forwarding while the checkpoint is
pending, including when the restored pair matches the previous approved head.
After losing the custody writer's reply, the trusted fixture controller retains
the independently verified committed head. The checkpoint identity reads the
exact job and dispatch again and finalizes only that expected head and pending
intent. A failed or missing finalization leaves the pending hold in place.
Use SQLite rollback journaling and `synchronous=EXTRA` for each checkpoint
transition. [SQLite synchronous settings](https://www.sqlite.org/pragma.html#pragma_synchronous) ·
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/)

Exercise the live protected gateway during pending finalization, a coordinated
restore to the previous head, and each one-sided restore. Verify authenticated
GETs and a repeated index PUT receive 503 during those windows. After recovery
of the exact current pair, check exact index readback, the same held dispatch
and the independent Distribution request counts. Use the existing bounded
fixture processes, deadlines and private loopback network.
[OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/)

## Tradeoffs

| Approach | Benefit | Cost |
| --- | --- | --- |
| Match both custody files | Detects one-sided failures without a third store. | Matching older copies can agree. |
| Advance an external checkpoint after a write | Adds a separately retained current head. | Losing the update can leave the old head approved. |
| Persist a pending checkpoint before the covered write | Holds both old and new heads until the intended commit is verified. | Adds an availability dependency and a recovery step if finalization is interrupted. |

The rehearsal enrolls the successor after the initial registry write enters its
hold. It covers one serialized alias admission through a trusted controller.
Qualification of all publisher mutations, simultaneous restoration of the
checkpoint volume, and cross-store races during an in-flight request are future
work.
