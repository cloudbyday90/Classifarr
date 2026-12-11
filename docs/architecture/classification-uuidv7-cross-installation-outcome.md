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

## Consumer review

The December 3 follow-up found no current Classifarr consumer that needs to
resolve a History record in another independent database. Astra checked the
application and operational paths. The GitHub issue search returned no request
for a portable History identifier. The roadmap describes sharing policy
configuration. [Roadmap](../roadmap.md#data-management)

| Consumer | Resolution observed |
| --- | --- |
| History API and operator profile panel | Read on the configured Classifarr instance under its administrator check. |
| Discord controls | Use the originating application's saved message and History binding. |
| Configuration archive | Carries source evidence. The collision rehearsal verified the evidence reader's local library scope. |
| Database migration | The documented full database dump and restore carries the History rows with their existing IDs. The consumer review did not rehearse a full-data restore. |

[Classification API](../api/classification.md) ·
[Discord delivery outcome](discord-delivery-history-id-outcome.md) ·
[Database migration](../POSTGRESQL.md#option-2-backup-and-migrate-data)

Keep BIGINT as the current History identity. The consumer review found two
local boundaries worth qualifying. The detail and profile routes pass their
unvalidated selector to PostgreSQL, and the profile panel declares a numeric
prop for a value the server can return as a string. The list route places
lifecycle event IDs in PostgreSQL JSONB as numbers. A local Node check
confirmed that adjacent values above the safe range collapse when read as
JSON numbers, and the History timeline uses those IDs as row keys.
[History routes](../../server/src/routes/classificationRouteHistory.mjs) ·
[Profile panel](../../client/src/components/history/LibraryProfilePanel.vue) ·
[RFC 8259](https://www.rfc-editor.org/rfc/rfc8259.html)

The [detail and profile outcome](history-detail-profile-id-outcome.md) records
the repair and verification for the first two reads.

The current History and authorization unit tests passed 86 checks. The
client API adapter passed 29 checks. Draft PR #601 was the sole open PR,
and its implemented receipt contract passed 42 Node and three Python
checks again. GitHub listed no open Dependabot PRs.
[PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)

## December 11 follow-up

The user decided to replace every sequence-backed primary key with UUIDv7 for
future-proofing, although no consumer requires it. The
[program record](uuidv7-key-replacement-program-design.md) supersedes "Keep
BIGINT" and the next step above. It keeps this review's evidence and recovery
findings as constraints.
