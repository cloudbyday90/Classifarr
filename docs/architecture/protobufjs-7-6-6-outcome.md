# protobufjs 7.6.6 qualification outcome

December 9, 2026 Eastern. Implementation of the
[approved design](protobufjs-7-6-6-design.md).

The server lock now resolves the single development protobufjs copy to 7.6.6.
One lock record changed; its resolved URL and integrity agree with npm
registry metadata. The installer decision moved from `protobufjs@7.6.5` to
`protobufjs@7.6.6` and remains denied. No other package or override changed.

The strict clean install and full package tree passed. All three consumers
resolve the deduplicated 7.6.6 copy. The server audit reported zero findings.
The dependency tooling suite passed 325 tests with one existing skip,
including the installer-identity policy, with OpenSSL on `PATH` and the pinned
npm 12.2.2. Dockerode's 19 shipped gRPC definitions loaded through the real
proto loader, and a message encoded and decoded with the installed copy. The
native-intent reconciliation PostgreSQL integration suite passed 5 tests; it
uses the integration database, not testcontainers.

## Next recommended item

Rerun the full OSV scan on `main`, then qualify the open Dependabot pull
requests against it.
