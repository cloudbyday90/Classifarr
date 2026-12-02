# December 2026 development tooling security updates

Reviewed December 2, 2026. Both the server and client locks resolve one
development copy each of `cross-spawn` `7.0.6` and `glob` `14.0.3`.
OSV identified both advisories on those exact versions. The root lock
does not contain either package. The previous runtime dependency patch
removed the separate transport findings from the production audit.
[cross-spawn advisory](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) ·
[glob advisory](https://github.com/advisories/GHSA-qxr8-q827-836c)

## Proposed changes

- Refresh `cross-spawn` to `7.1.2` in both locks. The existing ESLint
  ranges and the server's execa range permit it. Keep those ranges and
  avoid adding an override. `7.1.2` includes follow-up Windows
  compatibility fixes beyond the advisory's first patched version.
- Move both existing `glob` overrides to `14.0.7`, the latest release
  on the installed 14 series. `14.0.6` is the first patched release.
  The candidate's minimatch range accepts the existing `11.0.9` pin.
  The server already uses the override for Jest, coverage, and
  archive tooling. The client uses it through Vue test tooling.
- Update the existing exact-version contract. Test ordinary ignored
  file matching alongside the existing abort and matcher controls.
  Verify the installed launcher with ordinary process arguments,
  including a Windows command-shim round trip. Exercise the actual
  server and client consumers and retain the existing script policy.
- Regenerate only the affected lock resolutions. Review every diff
  and registry integrity, run strict clean installs, compare the
  installed trees, and rerun complete audits and OSV package queries.
  Keep application code, runtime dependencies, and workflow pins
  outside this batch.

[cross-spawn release](https://github.com/moxystudio/node-cross-spawn/releases/tag/v7.1.2) ·
[glob 14.0.7 source](https://github.com/isaacs/node-glob/tree/a47ab8380575764b6316df9aa1a2f4d22a08fe7e)

## Tradeoffs and recommendation

| Option | Benefit | Cost |
| --- | --- | --- |
| Refresh the lock and existing override | Targets both findings, preserves current consumers, and keeps the lock changes small | Glob still needs compatibility tests across consumers with different declared ranges |
| Upgrade ESLint, Jest, and Vue tooling together | Could eventually eliminate the glob override | Changes unrelated contracts and obscures which upgrade caused a regression |
| Pin an additional cross-spawn override | Forces one resolution during future regeneration | Duplicates constraints the current parent ranges already support |

Astra recommends the first option. Audit the exact lock and verify a
reproducible install before testing against it. Record the tested
versions and digests with the outcome so reviewers can trace the
evidence to the dependency graph that produced it. This applies
W3C's provenance model to development artifacts.
[npm lockfiles](https://docs.npmjs.com/files/package-lock.json/) ·
[npm ci](https://docs.npmjs.com/cli/npm-ci/) ·
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/)
