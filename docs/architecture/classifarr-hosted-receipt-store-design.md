# Classifarr hosted receipt store qualification design

The next publisher qualification uses four exact, temporary synthetic refs
in the Classifarr repository. The earlier protected ref proves public
readback of one annotated tag with explanatory text. Its rule protects that
exact name. The qualification uses a separate, temporary rule and fresh
v1 signatures over synthetic receipt data. It runs outside release workflows.
[Alias publisher outcome](classifarr-alias-publisher-outcome.md) ·
[Historical fixture rule](https://github.com/cloudbyday90/Classifarr/rules/28575096)

| Option | Benefit | Cost |
| --- | --- | --- |
| Annotated Git tags with exact reference creation | GitHub hosts both the original bytes and the atomic slot. A public reader can reopen the bytes independently. | Creation uses repository `contents:write`. Effective rules and the specific writer identity need their own tests. |
| Separate transactional service | A unique constraint and conditional transaction can coordinate receipt storage and alias admission. | Adds service operation, credentials, recovery, and an independently qualified deployment. |
| Workflow artifacts | Useful for diagnostics and copying results. | Retention and post-run upload make them unsuitable as pre-write authority. |

Use an annotated tag whose message contains one prefix and the original
receipt bytes as canonical unpadded base64url. Pin the repository ID and
the exact tag target commit. Keep Git object metadata separate from the
signed statement and its observation times. A tag object's existence alone
conveys no winning claim. A valid exact `201` reference response identifies
the winner. A `409` or `422` with an independently observed occupied exact
slot identifies a conflict. An ambiguous write acknowledgement holds the
operation under the publisher's existing rules.
[Git tags API](https://docs.github.com/en/rest/git/tags) ·
[Git references API](https://docs.github.com/en/rest/git/refs?apiVersion=2022-11-28) ·
[W3C PROV data model](https://www.w3.org/TR/prov-dm/)

Require a reviewed allowlist of up to four exact operation and phase pairs
before transport. Qualify absence by checking the public destination's
identity and requiring an empty, successful matching-reference response for
the exact name. Use fresh reads for the rehearsal and hold when a just-created
phase is still unavailable to the reader. Fail
closed on an HTTP 404, unexpected prefix matches, malformed metadata,
unavailable reads, and unexpected objects. Reopen the exact ref and its
annotated object from a separate process without credentials. Apply the
existing v1 verifier against independently supplied fixture trust.
[GitHub REST troubleshooting](https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api)

Protect the four named refs with update and deletion rules and an empty
bypass list. Race two clients for one slot. Challenge update and delete as
the same test actor that successfully created refs. Remove the temporary
rule and the fixture refs after verifying ownership. GitHub's object
storage has its own retention. Only synthetic data may enter it.
[GitHub rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets) ·
[Ruleset API](https://docs.github.com/en/rest/repos/rules?apiVersion=2026-03-10)

The current test actor administers the repository. A future publisher
requires independent proof of restricted creation and immutable existing
refs under its own narrower identity. A dedicated repository isolates the
repository-level Contents grant. Separate creation rules and actor bypass
from rules denying updates and deletes. Two releases targeting `latest`
have different operation IDs. Their slots can both exist. Reconcile an
unfinished predecessor before admitting a successor under a separate
target-wide guard. The workflow concurrency group only covers jobs that
participate in it.
[GitHub concurrency](https://docs.github.com/en/actions/concepts/workflows-and-actions/concurrency)
