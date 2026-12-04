# Archived provider receipt fixture design

Qualify one fresh public GitHub repository dedicated to synthetic release
receipts. Seed five signed v1 envelopes for two operations. Seal the expected
tag names, annotated object IDs, envelope digests, repository ID, and commit
from the fixture producer's own acknowledgements. Keep the synthetic public
verification key with the sealed input. Archive the repository after the
producer finishes, then have a credential-free observer verify the freeze
and the complete inventory.
[Loopback rehearsal](classifarr-provider-receipt-export-outcome.md)

## Authority and verification

1. Start with a new repository containing a README and zero tags, workflows,
   releases, or production content. Record the pinned base commit. Create
   only the five approved annotated tags while the fixture writer has access.
   One chain is complete and the other ends at `write_started`.
2. Seal the inventory before archive. Record repository metadata from an
   independent read after archive and challenge the freeze with exactly one
   fresh synthetic ref create using the creating actor. The challenge must
   fail and the test ref must be absent. Retain the archived fixture so the
   anonymous observation can be repeated.
3. Use the existing inventory and receipt verifier with a dedicated GitHub
   HTTPS reader. Require the pinned public repository to report `archived`
   before and after export. Confirm all GitHub tag pages, an empty terminal
   probe, the prefix set, exact annotation IDs, and original signed bytes.
   Read over a direct connection to the fixed API host with no credentials
   or redirects. A provider error withholds the result.

The observation applies to this repository and the interval tested. GitHub
allows repository owners to reverse archival. A live writer handoff still
needs its own independent proof of effective access and settled or held work.

## Options and recommendation

| Option | Benefit | Cost |
| --- | --- | --- |
| Archive a receipt-only repository | Freezes all expected tags and prevents additions to unrelated pages during the observation | Requires a small public synthetic fixture and an authorized archive |
| Freeze selected tag names in an existing repository | Reuses existing provider resources | Other tags can change the listing and a narrow rule may leave room for new refs |
| Use the loopback fixture as the sole evidence | Fast and deterministic | Leaves actual GitHub pagination, visibility, and write refusal unverified |

Use the archived fixture and keep the production publisher and package rights
outside this qualification.

## Official guidance reviewed December 4, 2026

- GitHub documents archive as read-only for tags, branches, and repository
  content, and documents how owners can unarchive the repository.
  [GitHub repository archival](https://docs.github.com/en/repositories/archiving-a-github-repository/archiving-repositories)
- The anonymous reader supplies the documented user agent and API version,
  and uses the bounded tag pagination checks from the loopback rehearsal.
  [REST troubleshooting](https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api) ·
  [REST pagination](https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api)
- Preserve source provenance and assess inventory coverage before handing the
  receipts to a cutover reader. [W3C Data on the Web Best Practices](https://www.w3.org/TR/dwbp/)
