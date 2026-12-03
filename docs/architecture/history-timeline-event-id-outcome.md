# Exact History timeline event ID outcome

Before the repair, the real administrator History list returned the same ID
for events `9007199254740992` and `9007199254740993`. The maximum BIGINT ID
also rounded when the driver decoded JSONB. The repaired projection keeps safe
event IDs numeric and serializes larger ones as exact decimal strings.
[Design and tradeoffs](history-timeline-event-id-design.md) ·
[History list API](../api/classification.md#get-apiclassificationhistory)

| Boundary | Verified result |
| --- | --- |
| PostgreSQL and HTTP | The largest safe ID stayed numeric. The adjacent events and the BIGINT maximum arrived as distinct decimal strings. |
| Timeline order and final outcome | The earlier timestamp placed the maximum ID first. Equal timestamps used numeric ID order, exactly one event retained `is_final`, and its stored outcome passed through. |
| Authorization and pagination | Anonymous and member requests received 401 and 403. The administrator response kept `no-store`, the selected media identity, and the expected timeline count. |
| Vue | Each adjacent event kept its DOM node when the reactive timeline reordered. |

Astra reviewed the SQL conversion, the existing Vue key, and the two
regressions. The run passed 40 disposable PostgreSQL integration checks,
105 focused server unit checks and 52 client checks. The source ownership
gate records the revised read projection with the same analysis classification.

Draft [PR #601](https://github.com/cloudbyday90/Classifarr/pull/601) was the
only open PR. Its remaining patch is design documentation. The implemented
receipt contract on `main` passed 42 Node and three Python checks. GitHub
listed zero open Dependabot PRs.

Next, check legacy `outcome_link.replacement_classification_id` through the
History list, detail, and replacement display. The existing reconciliation
fixture stores that reference as a numeric JSONB value, and the UI displays
the decoded value. Rehearse adjacent successor IDs and exact stored-reference
handling before choosing a repair.
[Reconciliation fixture](../../server/src/__tests__/integration/historic-route-safety-refresh-receipt-reconciliation.test.mjs) ·
[History display](../../client/src/views/History.vue) ·
[Replacement reference verification](history-replacement-reference-outcome.md)
