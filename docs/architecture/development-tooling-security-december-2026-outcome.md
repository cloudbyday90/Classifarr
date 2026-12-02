# December 2026 development tooling security outcome

Verified December 2, 2026 with Node `24.22.3` and npm `12.2.2`.
Both workspace locks now resolve `cross-spawn` to `7.1.2` and `glob`
to `14.0.7`. Existing parent ranges still admit `cross-spawn`, and
`glob` still uses the workspace overrides and `minimatch` `11.0.9`.
The parsed lockfile comparison found changes to only those two package
records in each workspace. The installs used the existing strict script
policy. [Design](development-tooling-security-december-2026-design.md)

## Verification

- npm's full-tree advisory counts changed from 15 to zero in the server
  and from four to zero in the client. The root and all three
  production-only audits returned zero before and after the change.
  npm includes dependent package entries in the full-tree totals.
- OSV Scanner `2.7.1`, verified using its published SHA-256, scanned all
  three locks with the repository configuration and returned zero findings.
- All 38 focused checks passed. They exercised normal process arguments,
  Windows command shims in paths with spaces, the server's installed
  execa, the client's installed launcher, ESM and CommonJS glob behavior,
  ignore filters, cancellation, and the existing bounded matcher controls.
  The coverage walker, archive creation, directory reads, ESLint configuration,
  and the beautifier's EditorConfig discovery all passed their existing checks.
- The client passed lint, typechecking, a production build, and all 7,751
  tests across 491 files. Fresh statement coverage measured 87.84%.

The advisory patch kept the dependency graph changes small. Keeping the
existing glob override still calls for compatibility checks on future updates.
The scanner results describe the advisory data available on the verification
date. [cross-spawn advisory](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) ·
[glob advisory](https://github.com/advisories/GHSA-qxr8-q827-836c)

## Qualified lockfile digests

| Lockfile | SHA-256 |
| --- | --- |
| `package-lock.json` | `8af83c58bbe9dbf67ffcfa5f77355e0cfbaf1558f648faddb01a7220c4a9e75e` |
| `server/package-lock.json` | `37861535e317cbfcec8699b1e31ae51796e3959cc711597dd7c40fe9686fb35d` |
| `client/package-lock.json` | `ebfb5976419462d4786d6ca67400138cbe6a64b1098bae3dd19c61c2469f198c` |
