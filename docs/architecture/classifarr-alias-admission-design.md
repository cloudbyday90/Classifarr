# Classifarr release alias admission design

The hosted receipt rehearsal admitted two distinct release intents for the
same Docker Hub `latest` alias. The opt-in promotion also verifies and writes
GHCR after the signed Hub result. The durable claim therefore covers the
entire paired promotion, including both native pulls and final alias checks.
[Hosted receipt outcome](classifarr-hosted-receipt-store-outcome.md) ·
[Promotion service](../../scripts/lib/releaseImagePromotion.mjs)

| Option | Benefit | Cost |
| --- | --- | --- |
| GitHub workflow concurrency | Serializes participating jobs while they run. | It has no durable unresolved-promotion state across job loss. |
| Time-limited lease | Admits a replacement after expiry. | A delayed registry command can still execute. The current registry client has no way to enforce a lease generation. |
| Durable target claim and exact settlement | Keeps the whole target held across interruption, including after a Hub result. | A lost invocation can leave an unresolved claim that requires separately qualified reconciliation. |

Use a durable target claim in the local opt-in path. The store atomically
admits one active owner per exact Docker Hub repository and alias. The
fixed promotion service also requires the associated GHCR alias before
settlement. A stable operation ID can be claimed once, including after
completion. The claim binds the operation, source revision, requested index,
target, and random owner ID. An acquisition requires a definite win and
exact durable readback before use. Record the activity and its evidence as
distinct facts.
[GitHub concurrency](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency?apiVersion=2022-11-28) ·
[W3C PROV data model](https://www.w3.org/TR/prov-dm/)

Keep the existing graph, authorization, and ancestry reads. Acquire after
preflight and before the paired alias recheck, Hub receipt operations, or
any registry writes. Retain ownership through both alias verifications,
native pulls, and a final recheck of the pair. Only the callback held by the
original invocation can settle the exact claim with the new signed Hub
result hash. Settlement persists history and frees the target atomically.
A lost settlement reply can resolve through an exact terminal readback.
An uncertain acquisition stops the caller. If it committed, the claim
stays held even if a later reader sees its row.
[SQLite partial indexes](https://www.sqlite.org/partialindex.html) ·
[SQLite atomic commit](https://www.sqlite.org/atomiccommit.html) ·
[Idempotent request guidance](https://docs.aws.amazon.com/wellarchitected/2023-04-10/framework/rel_prevent_interaction_failure_idempotent.html)

An interrupted or failed invocation leaves its active claim in the store.
Neither time nor observed alias state grants ownership to a replacement.
A saved Hub result remains readable evidence, including after partial GHCR
failure. The opt-in promotion refuses to use a prior Hub result to start
another effect. The existing dry-run path remains available for read-only
verification. The first batch exercises the real promotion service with
synthetic registries and disposable SQLite on local disk.

Hosted activation requires a separately qualified shared admission store,
effective coverage of every writer, and a reconciliation design. That
design must prove the old writer cannot still send or complete an effect
before it admits a successor. Establish a reconciled baseline before
activation. An empty or older store may be missing unresolved operations
from the receipt store and cannot serve as authority for new claims.
