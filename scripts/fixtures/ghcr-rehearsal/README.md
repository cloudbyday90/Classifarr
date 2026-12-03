# Classifarr release rehearsal

This repository holds a synthetic registry fixture for Classifarr release
engineering. The **Qualify isolated GHCR access** workflow runs by manual
dispatch on `main`. Before login the writer checks the dated production
package grant and the visibility of an existing fixture against the exact
workflow. It also verifies the existing fixture's digest and anonymous
pull denial before it publishes a new synthetic manifest. The writer and
the separate read-only job check the reviewed GitHub package ID, its private
visibility, and whether GitHub reports a source link. The reader checks the
manifest SHA-256 by tag and digest, verifies that its credential cannot start
a fixture upload, and verifies anonymous pull denial.

The checked-in grant observation identifies the private package separately
from the workflow repository. The writer uses only the package returned by
the baseline check. The reader compares the package in the writer's result
with the same observation. The jobs use short-lived tokens and never run
the fixture image. The run tag and digest are retained as evidence. Any
future signing rehearsal requires a separate workflow review.

The bootstrap run created a public synthetic package. The workflow is
disabled and the saved public observation is refused by preflight. Rehearsal
requires a fresh settings review of the separately seeded private fixture,
including its exact package ID and fixture-only Actions grant.

The independent readback and upload-denial workflows use the existing
private fixture and its exact signer link. The readback uses only GET.
The upload-denial job may attempt one empty upload start after its read
checks pass. It sends no image bytes and treats an opened session as a
failure. Both workflows are manual and use read-only job permissions.
