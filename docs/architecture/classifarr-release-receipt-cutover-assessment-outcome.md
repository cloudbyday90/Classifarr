# Read-only release receipt cutover assessment outcome

The December 4, 2026 rehearsal used the pinned PostgreSQL 18.6 container and a
separate SQLite receipt store. A child ran the legacy dispatch writer with
stub effects, committed the original signed envelopes, and returned source
fingerprints over its private control channel. The collector ran as a fresh
observer after the controller observed process exit.
[Cutover assessment design](classifarr-release-receipt-cutover-assessment-design.md)

| Check | Observed result |
| --- | --- |
| Writer stop | Collection refused an exited writer whose login could still connect. It also refused a `NOLOGIN` writer that stayed alive after disconnecting. It succeeded once the login was paused and the supervisor observed a clean exit. |
| Stable, read-only export | The PostgreSQL transaction used `REPEATABLE READ READ ONLY`, and the observer could not edit a journal row. Repeated assessments preserved both sources. |
| Source integrity | A copied file with a different run marker, a missing receipt, a same-count substitution, and a changed PostgreSQL result hash each gave an unavailable assessment. Either source exceeding its bound also refused. |
| Attribution | The genuine committed claim was accounted for. A signed orphan held only its own alias. A signed receipt placed in a sibling slot held both aliases even when the supplied test fingerprint matched the modified store. |
| Unresolved dispatch | A stopped writer with a complete signed chain and an unresolved dispatch kept its alias held. The report distinguished a verified open claim from an unassignable receipt. |

Astra reviewed the stop and completeness requirements. The collector scans
the receipt store independently of the journal lookup. Its report includes
configured aliases and bounded counts. Original envelopes, journals, and
fingerprints stay in the private rehearsal boundary.

```text
npm run test:local:release-receipt-cutover
npm run test:tooling:release-receipts
```

Three split-store integration tests, 103 Node receipt checks, and six Python
conformance tests passed. The assessment qualifies the trusted local fixture
and provides no hosted cutover authorization.

## Next recommended item

Qualify a read-only inventory of a frozen receipt namespace on a disposable
provider fixture. Explain how the provider proves pagination completeness and
check that a ref changed during export, a missing page, or an unknown extra
ref prevents a complete verdict. Use the same assessment only after the
provider-specific export and writer stop have independent evidence.
