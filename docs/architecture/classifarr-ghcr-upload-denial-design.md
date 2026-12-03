# Classifarr GHCR fixture upload denial design

The readback run verified the existing private fixture's exact source link,
tag, digest, and anonymous denial. The remaining question is whether a
signer job with `packages: read` can start an upload to that fixture under
the reviewed repository-level `Write` grant.
[Published fixture readback outcome](classifarr-ghcr-published-readback-outcome.md)

| Approach | Benefit | Limit |
| --- | --- | --- |
| Review settings and perform GET-only readback | Avoids even an empty upload session. | Shows authorized reading and the configured grant, but cannot prove upload denial. |
| Perform one conditional empty upload check | Tests the registry's enforcement with the same credential and exact fixture. | An unexpected success or a lost reply can leave an empty upload session. |
| Repeat the original publishing rehearsal | Tests a new image and both jobs end to end. | Requires a separate decision on the writer's package link rule and creates another image. |

Use a separate manual, first-attempt workflow in the signer repository.
Give it `contents: read` for checkout and `packages: read` for the job
credential. Use pinned actions and disable checkout credential persistence.
The GET-only reader and the original publisher stay disabled. This check
uses the existing fixture; it requires no grant or production workflow change.
[GitHub Actions workflow syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax) ·
[GitHub Actions secure use](https://docs.github.com/en/actions/reference/security/secure-use) ·
[GitHub package permissions](https://docs.github.com/en/packages/learn-github-packages/about-permissions-for-github-packages)

1. Confirm the exact private package and linked signer. Verify the pinned
   manifest by tag and digest and verify anonymous pull denial.
2. Request `pull,push` with the same job credential. Record `scope_denied`
   only for an explicit access refusal. A returned token may carry a subset
   of the requested scope, so require that bearer to verify the same digest
   before sending one empty upload-start request.
3. Record `upload_denied` only for an explicit refusal of the upload start.
   Authentication errors, timeouts, and unexpected replies are inconclusive.
   HTTP 202 is a failed restriction check. Attempt cancellation only for the
   validated upload session on the exact fixture and report the cleanup
   result separately. Send no blob bytes, manifest, tag update, or retry.

[Docker registry authentication](https://docs.docker.com/reference/api/registry/auth/) ·
[OAuth bearer errors](https://www.rfc-editor.org/rfc/rfc6750.html#section-3.1) ·
[OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/) ·
[Distribution upload cancellation](https://distribution.github.io/distribution/spec/api/#canceling-an-upload) ·
[HTTP Semantics](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2)

Record the package, immutable digest, signer revision, run, attempt, and
observed decision without credentials, raw responses, or session URLs. This
evidence applies to the tested job and fixture. It grants no publication or
release authority.
[W3C PROV data model](https://www.w3.org/TR/prov-dm/)
