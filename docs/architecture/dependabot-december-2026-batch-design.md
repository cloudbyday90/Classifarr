# December 2026 Dependabot batch qualification

December 9, 2026 Eastern. Design assessed at `9ff759020`, after the full OSV
scan of `main` passed.

Four Dependabot pull requests were open. Every one failed the shared OSV scan,
which the minimatch and protobufjs updates resolved. Two also failed their own
contract checks. Following the repository's practice, qualify each update
directly on `main` in its own commit; Dependabot closes the superseded pull
request. Nothing is merged from a Dependabot branch.

| Pull request | Update | Required change beyond the bot diff |
| --- | --- | --- |
| #603 | `actions/setup-node` 7.1.0 to 7.2.0 | Advance the exact revision asserted by six workflow contract checks and one workflow test |
| #604 | root axios 1.21.1 to 1.22.0 | None; verify proxy routing because `proxy-from-env` is removed |
| #605 | server undici 8.13.1 to 8.14.0 | Move the reviewed version in two compatibility controls |
| #606 | server knip 6.49.0 to 6.51.1, globals 17.14.0 to 17.15.0 | None; review the new `globster` dependency |

## Decisions

- **setup-node.** The `v7.2.0` tag resolves directly to commit
  `8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce`. The release changes Node manifest
  retrieval, alias resolution and which token is sent to GitHub endpoints. The
  GHCR rehearsal fixtures keep their reviewed pins; no test ties them to the
  live workflows.
- **axios.** Version 1.22.0 moves proxy environment lookup into axios and still
  declares `follow-redirects ^1.16.2`, so the reviewed 1.16.2 pin stays valid.
  Only two developer scripts import root axios. The client keeps its own pin.
- **undici.** Version 8.14.0 keeps the 8.13.1 composition guard: cache before
  redirect is still refused with `UND_ERR_INVALID_ARG`, and redirect before
  cache is admitted. The probe's version branch and the direct-copy pin move to
  8.14.0. The Discord SDK copies stay on 6.29.1.
- **knip.** Version 6.51.1 replaces tinyglobby with `globster` 1.0.1, published
  from knip's repository by its maintainer, with no install scripts and only
  `picomatch` as a dependency. The OXC parser and its platform bindings move
  from 0.160.0 to 0.161.0. Keep the existing `smol-toml` 1.9.0 override, which
  knip 6.49.0 already ran under despite declaring `^1.9.1`.

## Verification

Generate locks with npm 12.2.2. Run strict clean installs, full trees and audits
for each changed workspace. For setup-node, run every workflow contract check
and the release workflow suites. For axios, route requests through a local proxy
and confirm exact-host and wildcard `NO_PROXY` bypass. For undici, run the
compatibility, transport and TLS suites and the full server unit suite. For the
tooling batch, run server lint, knip and the dependency tooling suite.

## Official references

- [actions/setup-node v7.2.0](https://github.com/actions/setup-node/releases/tag/v7.2.0)
- [axios v1.22.0](https://github.com/axios/axios/releases/tag/v1.22.0)
- [undici v8.14.0](https://github.com/nodejs/undici/releases/tag/v8.14.0)
- [knip releases](https://github.com/webpro-nl/knip/releases)
