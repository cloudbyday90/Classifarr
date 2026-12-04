# Archived provider receipt fixture outcome

On December 4, 2026, the fixture repository was created with a README on
`main`, no workflows, and five synthetic annotated tags. Repository ID
`1483433101` was verified before and after archive. Each receipt points to
`4b534f76a2cd5ab9d2dd386e3a34eddef2e25365`. The seal was captured from the
creating actor's exact ref and annotated-object acknowledgements before the
repository was archived.
[Archived fixture](https://github.com/cloudbyday90/classifarr-receipt-archive-fixture) ·
[Fixture design](classifarr-archived-receipt-fixture-design.md)

| Check | Observed result |
| --- | --- |
| Writer freeze | The archived GitHub API refused the same actor's probe ref with HTTP 404. The authenticated Git transport then reported that the repository was archived and read-only and returned HTTP 403. A separate ref read confirmed that the probe was absent. |
| Anonymous export | A separate GET-only reader observed the pinned repository in archive state before and after the read. It verified two populated tag pages and an empty terminal page, plus every exact ref and annotated object. |
| Original signatures | All five synthetic envelopes matched the independently sealed bytes and verified under the pinned public key. One operation was complete and one remained unresolved. |

The fixture remains archived for repeatable observations. It has no workflows
or production data. The manifest digest is
`sha256:45c3927047f187c7d25fa67ed0b8a0ca4c9626919a5c61373a65a4302a0628b5`.
[Pinned fixture input](../../scripts/fixtures/classifarr-archived-receipt-fixture.json)

```text
npm run test:tooling:archived-receipt-fixture
```

This result qualifies the observed public GitHub tag namespace. Archive
can be reversed by an owner. It establishes neither a production writer stop
nor a production journal boundary.
[GitHub repository archival](https://docs.github.com/en/repositories/archiving-a-github-repository/archiving-repositories)

## Next recommended item

Bind the archived provider manifest to a disposable PostgreSQL journal
snapshot with independently witnessed writer stop. Verify that the cutover
assessment accounts for the settled claim and retains the unresolved hold.
[Archived journal outcome](classifarr-archived-receipt-journal-outcome.md)
