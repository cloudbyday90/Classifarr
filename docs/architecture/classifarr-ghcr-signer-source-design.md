# Classifarr GHCR signer source verification design

GitHub's package settings show the repository roles under **Manage Actions
access**. The available Packages API exposes package metadata such as
visibility and linked source, without a documented operation for inspecting
or changing these Actions roles. Review package access separately from source
identity. A repository link and an Actions grant serve different purposes.
[GitHub package access controls](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility#ensuring-workflow-access-to-your-package) ·
[Packages REST API](https://docs.github.com/en/rest/packages/packages)

| Approach | Benefit | Cost |
| --- | --- | --- |
| Compare only the workflow hash | Quick to check against the existing grant record. | Misses changed helper code and additional workflows. |
| Compare the full signer tree while it is disabled | Verifies the exact reviewed files, file modes, and absence of additional workflows. | Requires a pinned Classifarr commit and a fresh GitHub read. |
| Dispatch the signer to check access | Tests its effective job credentials after approval. | Can publish another synthetic image. Requires reviewed package grants and source first. |

Use the full-tree check before considering dispatch. Read the expected
workflow, helpers, observation, README, and license from an immutable
Classifarr Git commit. Verify the signer repository ID, default branch,
workflow ID and path, and disabled state through GitHub. Read the exact
commit and its complete tree. Require each expected blob ID and regular file
mode, exactly the two workflow directories, and no extra entries. Recheck the
branch and workflow state before returning the result. A moved branch,
enabled workflow, or truncated listing fails the check.
[Git tree REST API](https://docs.github.com/en/rest/git/trees) ·
[Actions workflows REST API](https://docs.github.com/en/rest/actions/workflows)

The developer diagnostic `scripts/verify-ghcr-signer-source.mjs` accepts an
exact Classifarr commit. It reports both commit IDs, the signer tree ID,
the file count, and the observed workflow state. It reads Git and GitHub
metadata and leaves publication to the separately approved qualification. W3C PROV's
distinction between the reviewed artifact, its synchronization, and the
operator's grant observation applies to this evidence.
[W3C PROV data model](https://www.w3.org/TR/prov-dm/)

For the first smoke test, require a fresh settings review of the private
fixture and a single explicit **Write** grant to the signer repository.
Review the absence of a signer grant on production separately. Keep the
writer and reader tokens scoped to their jobs. GitHub warns that forks of
a public repository may gain access to its granted private packages, so
only synthetic content belongs in this fixture. The enabled qualification
must independently verify the baseline digest and anonymous denial before
publishing, then verify the exact new manifest and reader upload denial.
[GitHub workflow permissions](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#permissions) ·
[Private package bootstrap design](classifarr-ghcr-private-bootstrap-design.md)
