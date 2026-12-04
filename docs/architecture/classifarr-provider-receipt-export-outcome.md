# Read-only provider receipt export outcome

The December 4, 2026 rehearsal used a disposable loopback server with GitHub's
documented tag page, reference, and annotated object response shapes. The test
controller sealed the expected repository, namespace, commit, object IDs, and
receipt bytes before the server accepted connections.
[Provider export design](classifarr-provider-receipt-export-design.md)

| Check | Observed result |
| --- | --- |
| Complete export | The reader returned eight original signed envelopes across three populated pages and one empty terminal probe. One of the three operations remained unresolved. |
| Page gaps | Missing pages, early termination, skipped and repeated pages, repeated tags, and malformed continuation stopped the export before any annotated objects were fetched. A full final page still required the empty probe. |
| Ref integrity | An extra ref, a same-count substitution, and an unrelated repository tag each prevented completion. Both the per-ref reads and the final prefix reread rejected changed object IDs, including a ref that still pointed to the same commit. |
| Receipt integrity | A changed annotated object, changed envelope bytes, and a sealed envelope signed for another operation failed the export. |
| Transport | The reader sent GET requests without credentials. It refused external pagination links, redirects, and oversized bodies. With environment proxy support enabled, the control request reached the proxy and the export reader went directly to the fixture. |

Astra confirmed that the old four-slot lookup cannot establish namespace
completeness and that the whole-repository tag scan needs a dedicated fixture.
The output keeps original receipts in the private assessment path and exposes
only counts in the summary. The local rehearsal establishes the verifier's
response to observed drift. Hosted freeze and pagination behavior need
independent evidence.

```text
npm run test:tooling:release-receipts
```

The command passed 120 Node tests and six Python conformance tests. The
existing six exact-slot adapter tests passed separately.

## Next recommended item

Qualify a dedicated provider namespace with an independently recorded writer
stop and exact manifest. Verify that the provider returns the same complete
set to a read-only observer, including the terminal page behavior and the
annotated object IDs. Apply the PostgreSQL cutover assessment to this source
only after the provider evidence establishes both its freeze and completeness.
