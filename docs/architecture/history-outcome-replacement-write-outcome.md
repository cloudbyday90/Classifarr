# Exact History replacement IDs during outcome edits

The disposable PostgreSQL rehearsal reproduced a persistent precision loss.
An unrelated routing edit changed the stored replacement ID from
`9007199254740993` to `9007199254740992`. Reconciliation moved from the
intended routed successor to the adjacent failed row. The BIGINT maximum
also rounded in an earlier outcome transition.
[Design and tradeoffs](history-outcome-replacement-write-design.md)

| Verification | Result |
| --- | --- |
| Durable replacement reference | The repaired writer preserved exact current and historical replacement values and kept legacy numeric JSONB types. Reconciliation still selected the intended row. |
| Concurrent outcome edits | PostgreSQL showed the standalone writer waiting on the caller's row lock. The saved outcome then contained both routing edits and the original replacement ID. |
| Caller rollback and input admission | A caller could roll back an exact replacement write. Invalid new IDs were refused before changing the stored row. |
| Older JSON data | The writer preserved a noncanonical numeric token in storage and returned no exact ID for it. |
| Decode failure | A deeply nested object that exceeded the reviver's depth kept its original metadata. The writer issued no update. |

Astra reviewed the write contract and the transaction boundary. Eighty-two
PostgreSQL integration tests and 175 focused server unit tests passed.
The inventory ownership check can inspect the fixed History SQL directly,
so its stale indirect-query review entry was removed.
[Receipt integration regression](../../server/src/__tests__/integration/historic-route-safety-refresh-receipt-reconciliation.test.mjs)

Next, qualify legacy numeric `replacement_task_id` in the same History
writer and in the Retry Task label. Seed adjacent BIGINT tasks and check
the saved value during an unrelated edit. Historical values already rounded
in storage need independent recovery evidence.
[Retry writer](../../server/src/services/classificationRetryService.mjs) ·
[History display](../../client/src/views/History.vue) ·
[Retry Task verification](history-replacement-task-id-outcome.md)
