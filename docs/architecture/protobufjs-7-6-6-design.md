# protobufjs 7.6.6 qualification

December 9, 2026 Eastern. Design assessed at `da06d7d54`.

The full OSV scan of `main` reports two advisories published December 9 for
the server's development protobufjs 7.6.5: GHSA-vr58-973w-rrxh (medium,
unbounded recursion in `Any.fromObject`) and GHSA-85hq-9rm8-3w8q (low,
decoding across field and message boundaries). Both are fixed in 7.6.6. The
finding fails the scan on `main` and on every open pull request.

protobufjs reaches the server only through testcontainers, dockerode and the
gRPC proto loaders, all development dependencies. Every declared range
(`^7.2.5`, `^7.3.2`, `^7.5.5`) admits 7.6.6, so no override is needed. Version
7.6.6 keeps the same dependency ranges and the same `node scripts/postinstall`
installer. The reviewed install-script decision is pinned by exact identity,
so move the denied `protobufjs@7.6.5` entry to `protobufjs@7.6.6` and keep it
denied. The toolchain policy test requires the decision keys to match the
locked installer identities.

| Approach | Benefit | Cost or limit |
| --- | --- | --- |
| Update the transitive lock to 7.6.6 | Closes both advisories within existing ranges | Requires moving the exact installer decision |
| Add an OSV exception | No graph change | Accepts fixable findings without an exception policy |
| Override protobufjs | Pins regardless of parents | Unnecessary while every range admits the fix |

Generate the lock with npm 12.2.2 and scripts disabled, then run a strict
install, full tree, audit and the dependency tooling suite. Load dockerode's
shipped proto files through the real gRPC proto loader and round-trip one
message with the installed protobufjs.

## Official references

- [GHSA-vr58-973w-rrxh](https://github.com/advisories/GHSA-vr58-973w-rrxh)
- [GHSA-85hq-9rm8-3w8q](https://github.com/advisories/GHSA-85hq-9rm8-3w8q)
- [protobufjs repository](https://github.com/protobufjs/protobuf.js)
