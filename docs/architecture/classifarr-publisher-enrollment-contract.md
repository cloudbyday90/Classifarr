# Classifarr local publisher request and enrollment

The v1 request schema has two envelope fields, `payload` and `signature`.
The executable schema is shared by producer signing and publisher intake.
[Request validator](../../scripts/lib/releasePublisherRequest.mjs)

| Payload field | Required value |
| --- | --- |
| `schema` | `classifarr.release-publisher-request.v1` |
| `publisher` | `instance` and exact opaque `repositoryId` string |
| `operation` | `publish_version_tag`, `publish_attestation`, or `promote_alias` |
| `destinations` | `hub` and `ghcr`, each with exact `authority` and `repository` |
| `build` | `workflow`, `workflowRevision`, `sourceRevision`, `runId`, `runAttempt`, `tagObject`, `versionTag`, `stagingRepository`, `requested`, and `attestationDigest`. The version tag identifies `refs/tags/<versionTag>`, and `tagObject` pins its immutable object. The `requested` object contains `index`, `amd64`, and `arm64` SHA-256 digests. |
| `releaseId`, `previousLatest` | For version and attestation operations both are `null`. Promotion requires an exact release ID string and the previous digest or `null` for each of `hub` and `ghcr`. |

The envelope is canonical UTF-8 JSON with object keys sorted and no extra
fields or whitespace. Sign the schema literal, a zero byte, and the canonical
payload with the enrolled Ed25519 key. Encode the 64-byte signature as
unpadded base64url. The publisher checks exact canonical bytes and compares
the request to a full independently supplied enrollment before saving work.
[RFC 8032](https://www.rfc-editor.org/info/rfc8032/)
[RFC 4648](https://www.rfc-editor.org/info/rfc4648/)

## Independent enrollments

Each [example enrollment](../../scripts/fixtures/classifarr-publisher-enrollments.example.json)
contains its own Ed25519 public key in DER SPKI and its exact allowed requests.
Load `publicKeySpki` as a public `KeyObject` and pass it as `publicKey` with
`requests` to the existing verifier. Each enrollment is for one publisher
and one disjoint destination pair. The examples carry placeholders for
artifact digests. The executable rehearsal builds and verifies fixture bytes.

The request can claim only a destination and operation already covered by
the independently reviewed enrollment. It contains no credential references
or secrets. A future hosted credential reference belongs to server-side
enrollment, and a future GitHub issuer can pin immutable repository and
workflow identity using OIDC claims.
[GitHub Actions OIDC](https://docs.github.com/en/actions/reference/security/oidc)
