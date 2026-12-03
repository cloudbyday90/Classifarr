# Classifarr GHCR hosted qualification outcome

On December 2, 2026 Eastern time, the package administrator supplied both
GitHub settings views. The fixture was private and displayed no linked
source or inherited access. Its one Actions entry was
`cloudbyday90/classifarr-release-rehearsal` (`1481208656`), with `Write`.
The production package showed `cloudbyday90/Classifarr` (`1118329568`) as its
linked source and only Actions repository, with inheritance enabled and
the `Admin` role. The review was recorded at `2026-12-03T00:32:42.000Z`.
[Grant observation](../../scripts/fixtures/ghcr-rehearsal/production-grant-review.json) ·
[Package access design](classifarr-ghcr-fixture-metadata-design.md)

The disabled signer tree matched all nine Classifarr source files after the
grant review was installed. One manual dispatch at signer revision
`b11f77538b78b7f064b60437316fcc3bd5c7c157` ran as attempt `1`. The writer
verified the private baseline and package ID `17532693`, and then published
one synthetic image. Its preflight package response did not report a source
link.
[Hosted run](https://github.com/cloudbyday90/classifarr-release-rehearsal/actions/runs/47004470272) ·
[Writer job](https://github.com/cloudbyday90/classifarr-release-rehearsal/actions/runs/47004470272/job/143905754813)

| Evidence | Result |
| --- | --- |
| Published fixture tag | `run-47004470272-1` |
| Writer's manifest digest | `sha256:9880d4728d24c6fdefacd093d7ab6be3393d86d32b40f7fd8e5699cb45f3a0c3` |
| Reader's GitHub metadata | Matched the private package identity and returned a non-null repository field |
| Independent tag and digest readback | Pending because the reader stopped at the metadata check |
| Reader upload denial | Pending because the reader stopped before the probe |
| Fresh anonymous pull scope request | GHCR returned structured HTTP `401` |

The reader failed closed before its upload-denial probe. The recorded reader
error does not identify the linked repository or its inherited permissions.
GitHub documents that publishing with a workflow token can link the workflow
repository. The two job observations are consistent with that behavior but
do not establish the exact cause or access changes. The signer workflow was
disabled after the run. No second writer was dispatched.
[Reader job](https://github.com/cloudbyday90/classifarr-release-rehearsal/actions/runs/47004470272/job/143906088184) ·
[GitHub Container Registry](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry#pushing-container-images)

At `2026-12-03T02:29:23Z`, the administrator's post-run settings screenshot
showed the exact rehearsal repository as the linked source. Inheritance
was unchecked, the signer remained the only Actions entry with `Write`,
and the package was still private. This establishes which visible settings
changed after the write. The original rehearsal remains incomplete.
[Published fixture readback design](classifarr-ghcr-published-readback-design.md)

A separate GET-only run then verified the image by tag and digest and
confirmed anonymous denial.
[Published fixture readback outcome](classifarr-ghcr-published-readback-outcome.md)

A later job with `packages: read` verified the same image and received
an explicit denial when it attempted to start an empty upload.
[Upload denial outcome](classifarr-ghcr-upload-denial-outcome.md)
