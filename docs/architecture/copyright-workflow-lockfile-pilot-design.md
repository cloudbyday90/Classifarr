# Copyright Compliance workflow lockfile pilot design

The pilot is scoped to `.github/workflows/copyright-compliance.yml` at
`8d767f03b415897575d647d4dc344a7d8aea35d5`. This workflow uses a
`contents: read` token and two full-SHA action references. It calls no
reusable workflows. Rehearse the GitHub extension in a disposable
detached checkout and record the result before proposing runner changes.

GitHub supports per-workflow adoption of dependency lockfiles. A lockfile
records exact action commits and source repository and owner IDs, including
supported transitive action dependencies. Reusable workflow calls keep
their own pinning and lockfile boundary. Runner images and npm package
installs have separate controls.
[GitHub lockfile concept](https://docs.github.com/en/actions/concepts/security/workflow-dependency-lockfiles) ·
[General availability](https://github.blog/changelog/2026-10-28-github-actions-workflow-lockfiles-are-generally-available/)

| Option | Benefit | Cost |
| --- | --- | --- |
| Rehearse one workflow in a disposable checkout | Measures actual tool and provenance behavior with a small scope | Provides local evidence and defers runner enforcement |
| Enable a lockfile for all workflows | Extends recorded identities and transitive coverage broadly | Requires wider compatibility checks and more review when dependencies move |
| Continue with explicit commit pins | Keeps current pinned references easy to verify with existing tests | Transitive actions and numeric repository identities need separate review |

Use GitHub's immutable `gh-actions-lock` `v0.5.1` publisher artifact.
Verify the artifact SHA-256, run the scoped read-only report, and inspect
what the tool recognizes for the existing SHA references. Independently
resolve both official tags, commits, numeric repository identities,
and action manifests. If generation works, keep any produced lockfile
and proposed workflow edits in the disposable checkout, compare generated
bytes on repeated runs, and exercise the tool's verification boundaries.
An authenticated online run and `--verify-local` have distinct claims.
Record authentication or tool limitations in the outcome.
[Versioned tool instructions](https://github.com/github/gh-actions-lock/blob/v0.5.1/README.md) ·
[Immutable tool release](https://github.com/github/gh-actions-lock/releases/tag/v0.5.1)

Record the exact source revision, publisher binary digest, action source
identities, and observed tool results. This follows the W3C model of using
identified entities and activities to document derivation.
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/)
