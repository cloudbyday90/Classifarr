# December 2026 socket transport security update

The December 2, 2026 server production audit flagged Engine.IO
`6.6.11` and ws `8.22.0`. Both were exact overrides. The installed
Socket.IO `4.8.4` tree also resolved adapter `2.5.6`, which inherits
the ws finding. The tree shares ws with the Discord transport.
Classifarr's Socket.IO progress service is currently dormant in the
production entry point. The dependency finding alone does not
establish that a deployed installation exposes that server path.

Engine.IO fixes the upgrade error in `6.6.12`. Use `6.6.13` so its
publisher-supported ws range includes the patched `8.23` branch.
Use ws `8.23.1` in the existing shared override and resolve the
Socket.IO adapter to `2.5.9`, whose publisher range also supports
that ws version. Keep the Socket.IO parent and existing script rules.
[Engine.IO advisory](https://github.com/advisories/GHSA-v775-f652-7rv6) ·
[ws advisory](https://github.com/websockets/ws/security/advisories/GHSA-37g9-w4hg-h9qr) ·
[Engine.IO changelog](https://github.com/socketio/socket.io/blob/main/packages/engine.io/CHANGELOG.md)

| Option | Benefit | Cost |
| --- | --- | --- |
| Upgrade the two existing overrides and refresh the adapter | Resolves both advisories and agrees with both published parent ranges | Requires clean install and transport compatibility checks |
| Change only ws | Removes the reported ws copy | Leaves the direct Engine.IO finding and the older parent ranges |
| Add application-level handling or change the Socket.IO parent | Could independently change the exposed transport | Broader runtime changes while maintained compatible fixes already exist |

Regenerate the lockfile with lifecycle scripts disabled and verify
that only the approved resolution changes. Review available registry
integrities and compare the installed tree with the lock. Run a clean
install with the existing allow-script policy, verify ordinary
WebSocket upgrade, traffic, and polling, and rerun the audits and
normal gates. Keep the patch in its own `main` commit. A deployment
can take the fix in a later release.
