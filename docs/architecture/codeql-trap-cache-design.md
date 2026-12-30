# CodeQL TRAP cache design

Status: implemented in the workflow. The hosted checks in the last section
follow after the change is on `main`.

## Problem

CodeQL turns each source file into an intermediate form called TRAP before
it runs queries. The CodeQL Action can keep that intermediate form in the
GitHub Actions cache. At the pinned version, v4.39.7, it does so by default
on hosted runners.

On December 30, 2026 the repository used 10,444,786,216 bytes of cache,
against GitHub's standard limit of 10 GB. The list of caches showed:

| Caches | Entries | Size |
| --- | ---: | ---: |
| CodeQL TRAP, JavaScript | 18 | 7,919 MiB |
| npm | 19 | 1,246 MiB |
| Trivy | 8 | about 790 MiB |
| Gitleaks | 1 | 5 MiB |

GitHub deletes a cache that nobody used for seven days. At the limit it also
deletes the caches that were used longest ago. That was happening: of the 30
commits on `main` analyzed in the last seven days, 12 had already lost their TRAP
cache. Other workflows were affected as well: Trivy's caches of December 24 and
25 were gone too.

## What the action does

This was read in the action's source and in its compiled code at the pinned
commit `536ab0cf61cdc964bbc218ac93b5274e7c297b2c`:

- Analysis of the default branch never downloads a TRAP cache. It writes a
  new one and uploads it under a key that contains the commit.
- Analysis of a pull request downloads a TRAP cache and uploads nothing.
- The `trap-caching` input of the `init` step overrides the default. With
  `false`, the action skips the download, does not pass a cache folder to the
  extractor, and has nothing to upload.
- The action no longer has a cleanup feature for old TRAP caches. Its
  changelog recommends `trap-caching: false` to limit cache usage.

The GitHub Actions analysis does not store a TRAP cache, because its result
is below the action's minimum size for an upload.

## Decision

Set `trap-caching: false` on the `init` step. Nothing else in the workflow
changes: languages, `security-extended`, triggers, path filters, exclusions,
permissions, action pins and SARIF categories stay as they were.

The contract test `securityScanWorkflows.test.mjs` fails when the input is
removed or changed, and also when the scan's inputs, exclusions, triggers or
schedule change.

## Coverage

The cache holds results of extraction, not a list of files to analyze. The
extractor processes every file with or without it. Hosted runs confirm this:

| Compared runs | Cache | Files extracted | Difference |
| --- | --- | ---: | ---: |
| PR #610 and PR #609, December 19 | none / used | 6,810 / 6,810 | 0 |
| PR #609, two runs, December 19 | none / used | 6,810 / 6,810 | 0 |
| `main` and PR #620, December 29 | not read / used | 6,804 / 6,804 | 0 |

The three pull request runs of December 19 ran the same 103 JavaScript rules
and 23 GitHub Actions rules. Each reported no findings in the changed code.

The baseline for the check after the change is the analysis of `2ea093a57`:
6,449 JavaScript, 307 Vue, 12 GitHub Actions, 10 HTML and 2 TypeScript files,
with 103 and 23 rules.

## Time

Medians of the JavaScript job, measured in 38 hosted runs from November 23 to
December 30, 2026:

| Runs | Count | Download | Extraction | Upload | Whole job |
| --- | ---: | ---: | ---: | ---: | ---: |
| Pull request, cache used | 24 | 4 s | 6 s | none | 241 s |
| Pull request, no cache found | 2 | none | 37 s | none | 242 s |
| `main` and weekly scan | 12 | none | 45 s | 3 s | 449 s |

- A pull request run loses about half a minute of saved extraction. The whole
  job varies by more than that between runs, so the difference does not show
  in the job times above.
- Runs on `main` and the weekly scan lose nothing, because they never read a
  cache. They save the upload.

There were 23 pull request runs and 160 other runs in December.

## Alternatives

- **Keep only the newest cache.** This needs a cleanup job with permission to
  write to Actions. The action's own cleanup was removed.
- **Upload only from the weekly scan.** One cache of about 440 MiB would
  remain, and pull requests would keep part of the saving. It is up to a week
  old, is lost with each new CodeQL version, and the benefit is about ten
  minutes of runner time a month. It is not worth a condition in the workflow.
- **Incremental ("overlay") analysis.** GitHub decides which repositories use
  it. The hosted logs show that it is off here. It also stores databases in
  the same cache.
- **A larger cache limit.** This is paid storage for caches that `main` never
  reads.

## Checks after the change is on `main`

1. Both analysis jobs succeed and upload their SARIF results under the
   categories `/language:javascript-typescript` and `/language:actions`.
2. The number of files and rules matches the baseline, apart from files that
   were really added or removed.
3. The log contains no TRAP cache upload, and no new `codeql-trap-*` cache
   appears.
4. The caches that exist already are not removed by this change. GitHub
   deletes a cache that nobody used for seven days. Deleting them earlier is a
   separate step that needs its own approval.

## Sources

- [Action source at the pinned commit](https://github.com/github/codeql-action/blob/536ab0cf61cdc964bbc218ac93b5274e7c297b2c/src/trap-caching.ts)
- [Setting at the pinned commit](https://github.com/github/codeql-action/blob/536ab0cf61cdc964bbc218ac93b5274e7c297b2c/init/action.yml)
- [Action changelog at the pinned commit](https://github.com/github/codeql-action/blob/536ab0cf61cdc964bbc218ac93b5274e7c297b2c/CHANGELOG.md)
- [GitHub's cache limits and eviction policy](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching)
