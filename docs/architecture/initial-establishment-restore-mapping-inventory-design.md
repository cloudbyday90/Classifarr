# Initial establishment restore mapping inventory

Reviewed December 2, 2026. The current restore transaction resolves
the policy, library, intent, event, and snapshot links needed to save
an establishment receipt. The snapshot manifest keeps its original IDs.
After the next export, its relational owners are from the restored
database while its manifest still describes the original capture.

## Mapping inventory

| Archived reference | Evidence available during restore | Limit |
| --- | --- | --- |
| Policy and library | The source rows and the inserted or upserted destination rows | Library name and media type can reuse a destination library. The policy upsert follows that library. |
| Native intent | The inserted revision and its exact destination ID | Merge conflict reuse checks policy, version, and active state. Those checks do not prove the existing intent came from the archive. |
| Creation event and rollback snapshot | The exact IDs returned by successful inserts | A receipt that already exists after merge keeps its own event and snapshot. |
| Establishment receipt | The five destination references used for a newly inserted receipt | The existing receipt fallback looks up by policy. Historical actor fields attest to the source event and receipt, without mapping a current user. |
| Radarr or Sonarr configuration | A separate local configuration-ID map for each provider, used by relational routing rows | The archived manifest preserves the old local configuration ID. |
| Provider root, path, and quality profile | The stored provider-scoped values are copied to relational routing rows | The archive has no authoritative provider catalog or proof that an external ID still names the same destination. |
| Explicitly absent routing target | The source snapshot can record `routing_target: null` | Check direct library routing, fallback mapping, and native routing state before inferring that there is no effective route. Older exports can omit parts of that evidence. |

In the disposable PostgreSQL probe, both routed and unrouted
establishments kept distinct adjacent BIGINT links. Replace restore
remapped the relational policy, library, intent, event, and snapshot
IDs. The routed fixture's local Radarr ID changed from `1` to `4950`
and then `4951`. Its root ID `67` and profile ID `87` were copied.
The original manifest remained intact across both restores and the
intervening export. The unrouted fixture retained a null target.

## Proposed first change

Add focused integration coverage using the actual establishment,
export, and restore code against disposable PostgreSQL. Verify the
exact mapped graph and unchanged manifest for a configured route and
an explicitly unrouted policy, including a second export and replace.
Use deliberately distinct owner IDs and retain the existing merge and
reversion controls. Keep the fixture independent of any provider
network. The measured result is the presence or absence of evidence in
existing storage. It confers no new rollback authority.

## Guidance and tradeoffs

W3C PROV distinguishes an original entity from a derived entity and the
activity that created it. Preserve the captured manifest and keep any
future live binding as a separate derivation. PostgreSQL foreign keys
and unique constraints help verify exact links. A reused destination
row still requires evidence of the intended identity. I-JSON recommends
strings when exact 64-bit integers must cross JSON implementations.
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/) ·
[PostgreSQL constraints](https://www.postgresql.org/docs/18/ddl-constraints.html) ·
[I-JSON RFC 7493](https://www.rfc-editor.org/rfc/rfc7493.html)

| Option | Benefit | Cost |
| --- | --- | --- |
| Record the limits in tests first | Makes the observed remap and lineage boundaries repeatable with the current format | Restored snapshots with changed owners still need maintenance review |
| Add a separate verified live binding | Could qualify a narrowly defined restored snapshot | Needs origin, re-export, collision, and concurrent routing decisions before it can authorize a write |
| Rewrite snapshot owners in restore | Makes the current owner check pass for some cases | Loses historical evidence and can leave nested routing references stale |

Astra recommends the evidence batch first. A future live binding could
start with a conflict-free, first-generation replace of a policy with
verified absent routing. It would need durable provenance through the
next export and a way to distinguish a genuine match from coincident
numeric IDs. Any negative routing proof must remain valid across a
concurrent route edit. Keep the locked command as the final authority.
[OWASP transaction authorization](https://cheatsheetseries.owasp.org/cheatsheets/Transaction_Authorization_Cheat_Sheet.html)
