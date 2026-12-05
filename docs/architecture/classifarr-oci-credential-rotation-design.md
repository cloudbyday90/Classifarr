# Exclusive OCI writer and read-only recovery rehearsal

## Scope

Use disposable Distribution registries on loopback. Require native Distribution
authentication on the backend throughout the fixture. Only the local fixture
coordinator and its gateway receive the backend credential. The coordinator uses
it to seed the synthetic inputs. The gateway exposes only the exact enrolled OCI
routes and checks a separate ephemeral credential before forwarding. A writer
can read and PUT enrolled manifests. A distinct recovery identity can issue
only GET requests. Role credentials travel over private process IPC and stay out
of shared handoffs, journals, reports and logs. The loopback fixture uses HTTP
with disposable secrets. A network deployment requires authenticated TLS.

Rotation atomically replaces the one writer credential in the gateway. Check
authorization again after receiving a write body, before the sole upstream
dispatch. Requests already forwarded can complete after rotation. A complete
digest-bound acknowledgement and the supervised worker's observed exit still
determine whether a reserved write can be reconciled. Credential rotation and
visible bytes cannot release an uncertain reservation.

The gateway is limited to a single fixture repository and exact version, proof,
subject, referrers tag and alias references. Use the existing 1 MiB and four-second
exchange limits, and a finite request body deadline. There is no timed credential
fallback or write retry. Authentication failures and unknown responses preserve
the current queue state. The rehearsal adds no application endpoint or UI.

## December 2026 research and tradeoffs

| Approach | Benefit | Cost or limitation |
| --- | --- | --- |
| Short-lived repository-scoped registry tokens | Lets a registry enforce separate pull and push grants. | Issuance or expiration alone cannot establish immediate revocation of every already issued credential. [Distribution token scope](https://distribution.github.io/distribution/spec/auth/scope/) · [RFC 7009](https://www.rfc-editor.org/rfc/rfc7009.html) |
| Per-request check at the only writer ingress | Revocation affects new requests immediately. The recovery credential can be tested against the same endpoint. | Concentrates trust in the gateway. It needs an upstream credential, a narrow route policy and a deliberate approach to already accepted requests. [RFC 7662](https://www.rfc-editor.org/rfc/rfc7662.html) · [Distribution configuration](https://distribution.github.io/distribution/about/configuration/) |
| Independent readback and durable dispatch proof | Lets a recovery identity verify ground truth while avoiding additional writes. | Readback cannot resolve the outcome of a request whose acknowledgement was lost. [OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/) |

Use a loopback gateway that authorizes each request, a protected Distribution
backend and the existing witnessed journal. Apply W3C data minimization by
keeping credentials and transport bodies out of durable evidence. Backend
authentication prevents the published loopback origin from becoming an
alternative writer entry point for the two role credentials. [W3C Privacy Principles](https://www.w3.org/TR/privacy-principles/)

## Verification

Keep the old supervisor alive across rotation and repeat its valid manifest
request. Check authenticated denial through the gateway and at the protected
backend. Verify that the separate recovery process can read and reconcile an
acknowledged index, and that its PUT cannot reach the backend. Check the new
writer with an explicit promotion. Repeat with the original response held at a
barrier after forwarding, then drop the response. Confirm one accepted upstream
index write and a retained hold across recovery and attempted promotion.
