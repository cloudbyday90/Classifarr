# Classifarr GHCR private bootstrap outcome

On December 2, 2026, the private bootstrap repository published one synthetic
image in run `46984721981`, attempt `1`, at revision
`6ab9567f76afd6be95ef301dcca9cc67a3ffb5c9`. The seed job succeeded. The reader
failed during Actions setup because its checkout SHA contained a typo. The
correct pin was verified against the upstream action before use. The seed
workflow was disabled after that single attempt.
[Seed run](https://github.com/cloudbyday90/classifarr-ghcr-fixture-bootstrap/actions/runs/46984721981) ·
[Reviewed checkout revision](https://github.com/actions/checkout/commit/3d3c42e5aac5ba805825da76410c181273ba90b1)

The separate read-only run `46985292888`, attempt `1`, at revision
`81631879db8951ffd8810073361e042701c9f7c7` verified the original run tag by
GHCR's digest header and manifest bytes, re-read the same bytes by digest, and
observed an explicit anonymous denial. GitHub's authenticated package API
reported package `17532693` as **Private**, with one version and no linked
source repository. The digest below is the one independently observed at
readback. The seed's Buildx digest was written to the job summary and was
unavailable through the CLI logs, so it was not independently compared.
[Readback run](https://github.com/cloudbyday90/classifarr-ghcr-fixture-bootstrap/actions/runs/46985292888) ·
[Private fixture package](https://github.com/users/cloudbyday90/packages/container/package/classifarr-release-rehearsal-fixture-private-v1)

| Evidence | Observed value |
| --- | --- |
| Baseline tag | `bootstrap-46984721981` |
| Registry header and hashed bytes | `sha256:d6a28c7cd366ec0280b4df80ee8e606343c1fa5469cf47c0b6957a86888808c1` |
| GitHub visibility and version count | Private, one version |
| Anonymous pull | Denied |

Both bootstrap workflows and the existing signer workflow are disabled.
The signer's Git tree at `618fd09fc74849f96126c1526234226ddce2f36d` still had
the earlier workflow and helpers. It lacked `fixture-package.mjs`. The
local signer preflight now requires an explicit fixture-only `Write` grant
for the signer and rejects inheritance, extra grants, and administrator
access. The checked-in public observation still fails preflight. Astra
reviewed the creation rule, readback evidence, and minimum grant.
[Bootstrap design](classifarr-ghcr-private-bootstrap-design.md) ·
[Existing signer revision](https://github.com/cloudbyday90/classifarr-release-rehearsal/commit/618fd09fc74849f96126c1526234226ddce2f36d) ·
[Local regression tests](../../scripts/__tests__/ghcr-rehearsal-scope.test.mjs)

Draft PR #601 was the only open PR. Its receipt contract is already on
`main`. There were zero open Dependabot PRs.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)

The next hosted decision is the fixture-only Actions `Write` grant for the
existing signer. After reviewing that grant and the production exclusion,
deploy and verify the exact signer workflow and helper revisions. Then
qualify its writer and read-only job against the private baseline.
