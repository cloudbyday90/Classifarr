# December 2026 socket transport security outcome

The reviewed server lockfile resolves Engine.IO `6.6.13`, ws
`8.23.1`, and Socket.IO adapter `2.5.9`. Socket.IO remains at `4.8.4`.
There is one ws copy, shared by Socket.IO and the Discord gateway.
Astra independently checked the three npm registry integrities and
confirmed the resolved versions are outside both advisory ranges.
[Engine.IO advisory](https://github.com/advisories/GHSA-v775-f652-7rv6) ·
[ws advisory](https://github.com/websockets/ws/security/advisories/GHSA-37g9-w4hg-h9qr)

## Verification

- `npm ci` with the server's strict script policy installed 628 packages.
  `npm ls --all` passed, and the installed Socket.IO and Discord trees
  both resolved to the patched ws version.
- Two focused loopback tests verified ordinary Socket.IO traffic,
  acknowledgement timeout, and the supported polling-to-WebSocket
  upgrade. Three other cases were outside that focused run.
- The server production audit reported zero findings. The complete
  server audit dropped from 21 reported entries to 10. The remaining
  entries come from the existing `cross-spawn` and `glob` development
  advisories. OSV also matched both versions in the client lockfile.
  The full repository scan can still flag those development copies.
  [cross-spawn advisory](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) ·
  [glob advisory](https://github.com/advisories/GHSA-qxr8-q827-836c)
- The final backend run used the patched dependencies and retained
  workflow pins. It passed 65,051 tests across 1,959 suites with one
  skip and 89.29% statement coverage. The 47 focused PostgreSQL tests,
  type checks, dependency analysis, ESM checks, and coverage ratchet
  passed. The tooling run passed 126 tests with one platform skip.
- Root, server, and client production audits reported zero findings.
  The clean install in the main working tree matched the qualified
  dependency tree. The disposable databases were removed and the local
  app remained healthy.

The baseline `server/package-lock.json` SHA-256 was
`2190530554b2f6d83ed3b092d0f3a6a5b84b817343ad475a28d0da9c1dc3280e`.
The qualified lockfile SHA-256 was
`0e00932fae22ab3db752359b57131ee150b4b8de9e3eb72d9e7b52394b3ae6c7`.
The evidence applies to the checkout. Deployments take the fix through
their normal release and image upgrade process.

## Follow-up

Qualify the patched development packages in both workspaces and rerun
the full dependency scan before adopting an unrelated scanner update.

[Design, sources, and tradeoffs](socket-transport-december-2026-security-design.md)
