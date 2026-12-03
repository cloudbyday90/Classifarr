# Cross-installation History provenance outcome

On December 3, 2026, a configuration snapshot produced by Classifarr passed
maintenance restore into a second disposable PostgreSQL database. Both
databases had History ID `9007199254740993`. It referred to a film at the source
and to an unrelated series at the destination.
[Design and tradeoffs](classification-uuidv7-cross-installation-design.md)

| Check | Verified result |
| --- | --- |
| Export and input admission | The archive serialized the evidence's History ID as an exact decimal string. The maintenance input accepted it. |
| Merge restore | The restore reported verified completion. The evidence retained the source ID and authority metadata, and its library received a new local ID. |
| Policy purpose quality read | The reader counted one confirmed outcome genre for the imported library and zero for the unrelated destination library. |
| Destination History | The complete destination History row matched before restore, after restore, and after the evidence read. |

The new test and 33 neighboring backup tests passed on disposable PostgreSQL.
Another 17 focused unit tests passed, along with test lint and Markdown lint.
The test exercises merge, which retains the destination collision. Its result
covers configuration evidence and the policy purpose quality reader.
[Integration regression](../../server/src/__tests__/integration/backup-history-provenance.test.mjs)

Astra's review and the regression support retaining exact BIGINT for this
workflow. The imported reference describes the source record. Library and
media scope determine where the saved evidence counts. Production code, schema,
and APIs are outside this test-and-documentation change.

Draft [PR #601](https://github.com/cloudbyday90/Classifarr/pull/601) was the
sole open pull request. Its receipt contract is already on `main` and passed
42 local Node checks and three Python conformance checks. The draft's remaining
diff is a design document. GitHub listed zero open Dependabot pull requests.

The next UUIDv7 decision is whether a specific consumer needs to resolve a
History reference outside its originating installation. Start with that
consumer's required lookup, permissions, and retention. If the need is
confirmed, rehearse an additive UUIDv7 alongside BIGINT and verify full-data
recovery and legacy reference compatibility before planning deployment.
