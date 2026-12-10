# December 2026 Dependabot batch outcome

December 9, 2026 Eastern. Implementation of the
[approved design](dependabot-december-2026-batch-design.md).

All four updates, and the two follow-ups that Dependabot opened during the
batch (#607 and #608), landed on `main` in separate commits. Locks were generated
with npm 12.2.2. Strict clean installs, full package trees and audits passed in
every changed workspace, with zero findings. The dependency tooling suite
passed 325 tests with one existing skip after each update. Local runs used
OpenSSL 4.1.0 on `PATH` and Node 24.18.1, below the pinned 24.22.3.

- **setup-node 7.2.0 (#603).** Every workflow step and the Copyright Compliance
  lock use commit `8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce`. All eight
  workflow contract checks passed, as did 253 release workflow tests in 13
  suites, the security scan workflow test and the lock and runtime baseline
  controls.
- **axios 1.22.0 (#604).** One record was removed (`proxy-from-env`). A
  local check routed a request through `HTTP_PROXY` and confirmed that both an
  exact-host and a wildcard `NO_PROXY` bypass the proxy.
- **undici 8.14.0 (#605).** A direct check confirmed that cache before
  redirect is still refused with `UND_ERR_INVALID_ARG` and redirect before
  cache is admitted. Sixteen undici, transport and TLS suites passed 185 tests.
  The full server unit suite passed 65,242 tests with one skip. Its one failure,
  the Node 24.22.x DNS control, is unchanged and fails only because the local
  runtime is 24.18.1.
- **knip 6.51.1 and globals 17.15.0 (#606).** The lock adds `globster` 1.0.1,
  removes tinyglobby and moves the OXC parser and bindings to 0.161.0. The
  `smol-toml` 1.9.0 override is unchanged. Server lint and both knip modes
  passed, including uncached runs.
- **knip 6.53.0 (#607).** Dependabot opened this when it rebased the tooling
  group after #606 landed, and it was applied the same way. The lock matches the
  PR's lock package for package. It moves oxc-resolver and its bindings to
  11.25.0. That WebAssembly binding pins `@emnapi/core` and `@emnapi/runtime`
  to `2.0.0-beta.3`; both are development-only and optional, and install only on
  wasm32, so no supported platform installs them. The `smol-toml` 1.9.0
  override is unchanged. A strict clean install, the full tree and the audit
  (zero findings) passed, as did server lint, both uncached knip modes and the
  dependency tooling suite (325 tests, one existing skip).
- **undici 8.14.1 and js-yaml 5.5.1 (#608).** Dependabot opened this after
  undici published 8.14.1 with high-severity fixes, among them
  GHSA-fgj4-8x8v-fqhm (TLS servername kept across cross-origin redirects),
  GHSA-5p8q-mfqp-v63m (proxy agent TLS options dropped on some routes) and
  GHSA-v75p-g438-v7rr (protocol-relative redirect hops poisoning a shared
  cache). Application code does not compose undici's redirect, cache, retry or
  DNS interceptors itself, so direct exposure is limited. The update was taken
  as a security patch anyway. Both compatibility controls moved to 8.14.1, and
  all six probe modes passed, including the refusal of cache before redirect.
  A local attempt to reproduce GHSA-v75p on 8.14.0 did not trigger it, so no
  new regression case was added. The lock matches the PR's lock for js-yaml
  and undici; the PR's other differences come from its pre-#607 base. A strict
  clean install, the full tree and the audit (zero findings) passed, as did 21
  undici, transport, YAML and workflow suites (213 tests, with OpenSSL on
  `PATH` for the TLS fixture).

## Next recommended item

Review the `smol-toml` override. It forces 1.9.0 although knip has declared
`^1.9.1` since 6.49.0; decide whether to raise the floor to 1.9.1 or record why
1.9.0 stays.
