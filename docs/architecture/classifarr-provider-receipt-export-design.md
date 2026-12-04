# Read-only provider receipt export rehearsal

The rehearsal inventories one frozen synthetic receipt namespace through the
GitHub REST tag and reference interfaces modeled on loopback HTTP. A trusted
fixture controller prepares a versioned manifest before starting the observer.
It pins the repository identity, receipt namespace, target commit, exact
annotated tag object IDs, and SHA-256 of each original signed envelope.
The observer receives the manifest and its digest independently of the
HTTP responses. [Read-only cutover assessment](classifarr-release-receipt-cutover-assessment-outcome.md)

## Verification sequence

1. Read back the exact public repository identity. Enumerate the receipt
   prefix and compare every full ref and annotated object ID with the manifest.
2. Read the documented repository tag pages with a fixed page size of three
   and at most eight populated pages. Require exactly the expected names and
   target commit, with each name appearing once. Verify continuation links
   against the pinned origin and documented repository routes, then construct
   the next request locally. Confirm the terminal boundary with one empty
   page read. A missing page or truncated list cannot inherit a complete verdict.
3. Read each exact ref and its annotated object. Verify the object's name,
   commit, original envelope bytes, and signed v1 phase chain against
   independent trust. Exact slot and byte checks reuse the qualification
   store's encoding rules. A verified but unresolved chain remains unresolved.
4. Reread the prefix and the repository identity after fetching all receipt
   bytes. Return the private export and a redacted summary only after every
   check succeeds. GET requests stay on the configured loopback origin.
   The transport uses a direct HTTP agent. Redirects, unexpected statuses,
   oversized bodies, and timeouts fail closed.

The paginated repository tag list exposes a commit SHA. The Git reference
read supplies the annotated tag object ID, which distinguishes two receipts
pointing to the same commit. GitHub documents prefix matching as an array.
The rehearsal uses the paginated repository tags endpoint for page traversal.
Use a dedicated fixture repository whose entire tag set belongs to the
reviewed namespace. An unrelated repository tag also prevents completion.
Repeated reads catch observable drift. They depend on a separate source
freeze for changes that happen and reverse between observations.

## Options and recommendation

| Option | Benefit | Cost |
| --- | --- | --- |
| Independent manifest, paginated tags, and exact ref reads | Compares complete membership, original signed bytes, and object identity | Requires a separately trusted inventory and several bounded reads |
| Read only the already known receipt slots | Simple and cheap for checking individual receipts | Misses unexpected refs in the namespace |
| Use the paginated tag names alone | Detects duplicate names and page gaps | Can miss an annotated object replacement that preserves the target commit |

Use the first option for the local qualification. Keep the four-slot publisher
and release workflows outside this change. Hosted qualification requires its
own evidence for writer fencing, API consistency, and namespace completeness.

## Official guidance reviewed December 4, 2026

- GitHub documents `Link` continuation, the repository tags list, and the
  distinct reference and annotated object reads.
  [REST pagination](https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api) ·
  [Repository tags](https://docs.github.com/en/rest/repos/repos#list-repository-tags) ·
  [Git references](https://docs.github.com/en/rest/git/refs) ·
  [Annotated tags](https://docs.github.com/en/rest/git/tags)
- Node documents per-request agents and environment-configured proxy behavior.
  The rehearsal tests direct access from a process with proxy support enabled.
  [Node.js HTTP](https://nodejs.org/download/release/latest-v24.x/docs/api/http.html)
- W3C provenance and versioning guidance supports preserving object identity
  and keeping the original versioned envelopes with the export.
  [W3C Data on the Web Best Practices](https://www.w3.org/TR/dwbp/)
