# PostgreSQL release receipt custody outcome

The local December 4, 2026 rehearsal used the repository's pinned PostgreSQL
18.6 primary and standby. Two enrolled aliases exercised target attribution.
The original PostgreSQL writer ran only for the Classifarr binding it supports.
The second alias used synthetic receipt evidence. All effects were stubbed.
[PostgreSQL custody design](classifarr-release-receipt-postgres-custody-design.md)

| Check | Observed result |
| --- | --- |
| Legacy quiescence | Cutover refused a legacy login that could still connect. It also refused an existing session after `NOLOGIN`. After the child exited and its sessions closed, the cutover revoked its writer role. |
| Inventory and rollback | The old writer's original signed envelopes matched its claim and terminal hash. A database error during import rolled back both imported state and the role revocation. An authenticated orphan held only its assigned alias. Unassignable evidence held both in the inventory test. |
| Race and replay | Two current writer connections submitted equivalent v1 and v2 receipts. One reached the stub. Exact legacy replay verified all three original phases. A neighboring release ID stayed distinct. |
| Interrupted start | The start reached both databases before the client lost the acknowledgement. The callback did not run. The exact operation stayed held, and a state-only settlement failed PostgreSQL's phase check. |
| Promotion | The original primary stopped before promotion. The new primary retained the legacy bytes, the settled result, the held start, and the scope block. It refused new writes without a distinct standby. |

Astra reviewed the legacy writer boundary and receipt inventory. The final
fixture imports the original worker's exported bytes, copies them before
asynchronous writes, and holds the alias if a legacy journal reserved a write
without a matching saved start.

```text
npm run test:local:release-receipt-custody
npm run test:tooling:release-receipts
```

Three PostgreSQL custody checks, 103 Node receipt checks, and six Python
conformance checks passed on Windows with the pinned PostgreSQL 18.6 fixture.

These checks qualify a trusted local adapter with disposable endpoints. A
local process exit and database role revocation establish fixture quiescence.
A hosted cutover still needs separate evidence covering every registry writer,
the completeness of the exported inventory, and the authority to promote
or fence a database node. [PostgreSQL failover guidance](https://www.postgresql.org/docs/18/warm-standby-failover.html)

## Next recommended item

Qualify a read-only export and cutover assessment for the legacy receipt
store and dispatch journal together. Bind both to one stopped writer and
stable source snapshot. Report which aliases are fully accounted for, which
are held, and which evidence cannot be attributed before considering hosted
cutover or publisher activation.
