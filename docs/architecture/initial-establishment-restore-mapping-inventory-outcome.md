# Initial establishment restore mapping inventory outcome

The PostgreSQL regression now exercises the production establishment,
configuration export, replace restore, and readiness paths together.
Its three policies cover a Radarr mapping, a Sonarr mapping, and an
explicitly absent route. It uses distinct adjacent BIGINT IDs in each
of the receipt, intent, event, and snapshot tables.

The first replace and the replace after re-export both move the
relational IDs, including the receipt's exact links. The native target
and library fallback use the restored local configuration ID within
the correct provider. Root IDs, paths, and quality profiles keep their
saved provider values. The unrouted policy has a missing native target
and neither a direct nor a fallback configuration reference.

Both restores preserve each complete historical manifest and restore
path. The intermediate export contains the new relational links and
still carries the original owner and routing values in the manifest.
In these fixtures the old and new owner IDs are distinct. Readiness
reports `rollback_manifest_invalid` for each restored snapshot.
Existing tests separately cover merge retaining its original receipt,
command refusal, and completed replay.

## What the evidence supports

Prefer exact source-to-destination evidence gathered during a future
restore transaction. Preserve the original capture. A one-hop replace
with verified absent routing is the smallest candidate for a separate
live binding. It requires proof for the archived owner, newly inserted
intent and receipt, current direct and fallback routing, and the
absence of conflicting native targets. Merge reuse and routing-provider
identity need further evidence. A repeated restore can produce the
same numeric owner IDs by coincidence, so a future admission design
needs to identify restored snapshots independently of ID equality.

## Verification

The baseline passed 38 tests in four PostgreSQL suites. The expanded
run passed 47 tests across six suites, including the new repeated
restore and existing reference, retention, and exact-ID controls.

## Follow-up

Design how Classifarr records the origin and current owner for a
conflict-free first replace of an unrouted policy. Prove how the evidence
survives re-export and stays valid during concurrent route edits before
using it in rollback admission.

[Design, sources, and tradeoffs](initial-establishment-restore-mapping-inventory-design.md)
