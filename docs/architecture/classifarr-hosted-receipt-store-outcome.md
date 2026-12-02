# Classifarr hosted receipt store outcome

The disposable GitHub rehearsal passed on December 2, 2026. The four exact
synthetic refs used namespace `classifarr-receipt-qualification-20261202-8b906e2b0f99`
in public repository `cloudbyday90/Classifarr` with repository ID `1118329568`.
Each annotated tag pointed to `c21c290d84037b8809555362b6782b376469cdc3`.
The test actor was the repository administrator. The readback used fresh
local processes against GitHub over HTTPS without credentials.
[Design](classifarr-hosted-receipt-store-design.md) ·
[Qualification adapter](../../scripts/lib/githubReceiptQualificationStore.mjs)

| Control | Observed result |
| --- | --- |
| Competing creates on the same intent slot | Two processes submitted different signed attempts. GitHub returned one `201` and one `422`. Independent readback matched the winning bytes. |
| Incomplete chain in a fresh reader | The reader recovered intent and start and held. It performed zero verification callbacks, registry writes, and count reads. |
| Complete chain in a fresh reader | The reader verified all three signed envelopes and their exact SHA-256 hashes. It performed one inert verification callback with zero registry writes and count reads. |
| Protection under the creating actor | Temporary ruleset `28582997` had an empty bypass list and matched only the four exact refs. GitHub rejected both the update and delete with `422` rule denials. |
| Two release IDs for the same alias | GitHub admitted the second intent while the first operation had a start without a result. The receipt slots provide per-operation exclusivity. |
| Cleanup | The rehearsal removed temporary ruleset `28582997` and all four refs. A separate Git ref listing confirmed absence. The historical ref and ruleset `28575096` matched their original values. |

The first run missed the newly created result in a credential-free read
and held safely. Its cleanup removed the same four refs and temporary rule
`28582860`. The rerun reused those names, verified the window's exact slot
allowlist before any request, and used explicit no-cache headers and unique
public read URLs. The complete positive read succeeded on the first rerun
probe. Hosted visibility still warrants a bounded hold and read-only
recheck when positive evidence is missing.

The preserved local rehearsal results have SHA-256 digests
`c010369a4b04ce0f548d9d960c311214836ea08f7212affc3bfa6b1474b53fe7`
for the first run and
`18ac08db2e32a240571808f90536d0bf53d8419877dd22ac7a33f2ca0e9d32ab`
for the passing rerun. Six adapter tests, 75 existing release and security
tests, and Python conformance in both modes passed. The local tooling
suite passed 221 tests with one Linux-only check skipped on Windows.
[Adapter regression suite](../../scripts/__tests__/github-receipt-qualification-store.test.mjs)

GitHub listed only draft PR #601 at
`822002ea47ca1672bdc74f3999e2007aed712ce1`. Its phase one is already on
`main`, and the draft stayed open. There were zero open Dependabot PRs.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)

The durable admission follow-up qualified holding a newer release for the
same alias after a predecessor stopped, including after a signed Hub result
or GHCR mutation. Pair the control with a reconciled starting point, a
separate evidence repository, and independent checks of actual writer
permissions before release integration.
[Alias admission outcome](classifarr-alias-admission-outcome.md) ·
[GitHub rule layering](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets)
