# Classifarr release rehearsal

This repository holds a synthetic registry fixture for Classifarr release
engineering. The **Qualify isolated GHCR access** workflow runs by manual
dispatch on `main`. It checks that its writer receives an explicit denial
when requesting production push scope. The writer publishes a small synthetic
fixture to the private rehearsal package. A separate read-only job checks
that its push request and anonymous pull are denied, then reads the fixture by
tag and digest and checks the manifest SHA-256.

The fixture has its own package and workflow identity. The workflow uses
short-lived job tokens and does not run the fixture image. The package and
run tag are retained as evidence. Any future signing rehearsal requires a
separate workflow review.
