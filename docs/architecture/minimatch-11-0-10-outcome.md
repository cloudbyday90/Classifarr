# minimatch 11.0.10 qualification outcome

December 9, 2026 Eastern. Implementation of the
[approved design](minimatch-11-0-10-design.md).

Both workspace overrides now pin exact minimatch 11.0.10. Each lock changes
one development record, minimatch itself. The resolved URL and integrity
agree with npm registry metadata. Glob 14.0.7, the nonrecursive matcher and
brace-expansion records, the other overrides and install script policy are
unchanged. Locks were generated with npm 12.2.2 and scripts disabled.

The new cache control failed on the installed 11.0.9 in both trees and both
module formats. A later option-less caller matched case-insensitively after
one JSON-parsed `__proto__` option, which reproduces the advisory. After the
update all four cases passed, and explicit `nocase` still matched.

Strict clean installs and full package trees passed for server and client.
Every consumer resolves to the single overridden 11.0.10 copy. Full npm
audits reported zero findings for root, server and client. The client lint,
both type checks, production build and all 7,780 unit tests in 492 files
passed.

The dependency tooling suite passed 325 tests with one existing skip. The
first local run reported 15 failures that were environmental. Running npm
scripts with the global npm 12.0.2 failed seven toolchain controls that assert
the reviewed 12.2.2 distribution. Seven transport controls and one bundled TLS
control need `openssl` on `PATH`, which this host lacked. The full suite passed
with the pinned npm and OpenSSL 4.1.0 available. The local Node runtime was
24.18.1, below the pinned 24.22.3; npm reported the engine warning only.

## Next recommended item

Qualify the open Dependabot pull requests now that the shared OSV failure is
resolved. The setup-node update needs its asserted action revision advanced,
and the undici update needs its patch compatibility controls reviewed.
