# Exact History detail and profile outcome

Classifarr's administrator History detail and profile reads now validate
canonical PostgreSQL BIGINT IDs before querying. Both handlers send
`Cache-Control: no-store` after authorization. The profile adapter checks
the same ID range before building a URL, and the Vue panel accepts both
numeric and exact decimal-string IDs.
[Design and tradeoffs](history-detail-profile-id-design.md) ·
[API contract](../api/classification.md#get-apiclassificationhistoryid)

| Verification | Result |
| --- | --- |
| Safe ID, adjacent large IDs, and the BIGINT maximum | Disposable PostgreSQL returned the distinct detail, corrections, and saved profile for each exact ID. Safe response IDs stayed numeric. |
| Anonymous, non-administrator, and malformed input | Both routes returned 401, 403, or 400 as appropriate. Each refusal stopped before the History query. |
| Missing History row or profile snapshot | The existing 404 messages still distinguish those cases. Successful and handler-generated 400 and 404 responses carry `no-store`. |
| Browser adapter and panel | The adapter rejected invalid values locally and preserved valid URL digits. Vue rendered profiles for both accepted prop types without warnings. |

Astra reviewed route authorization, string binding, cache behavior, and
payload compatibility. The verification run passed 38 PostgreSQL integration
checks, 105 server unit checks for History and nearby routes, and 48 client
checks. The source ownership review includes the new read gate and the previously
shipped backup provenance validation. Both additions check an ID before
database work.

Draft [PR #601](https://github.com/cloudbyday90/Classifarr/pull/601) was the
sole open PR. Its remaining patch is a design document. The receipt contract
already on `main` passed 42 Node and three Python checks. GitHub listed zero
open Dependabot PRs.

Next, preserve the exact IDs of nested History timeline events. Keep safe
event IDs numeric and serialize larger event IDs exactly before PostgreSQL
JSONB is decoded by the driver. Verify that adjacent large events remain
distinct in the list response and as Vue keys.
[Consumer review](classification-uuidv7-cross-installation-outcome.md#consumer-review) ·
[Timeline verification](history-timeline-event-id-outcome.md) ·
[JSON interoperability](https://www.rfc-editor.org/rfc/rfc8259.html)
