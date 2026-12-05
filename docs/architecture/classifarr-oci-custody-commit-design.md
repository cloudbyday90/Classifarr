# OCI custody commit acknowledgement loss design

Reviewed December 5, 2026. The [custody rollback rehearsal](classifarr-oci-custody-rollback-outcome.md)
qualified writer loss before commit. This slice checks the outcome when a
caller loses the response after SQLite has committed both custody files.

## Recommendation

In the protected Linux and Distribution rehearsal, leave the accepted index
dispatch held. Use an enrolled, signed alias request whose effect is absent.
With the existing publisher store, admit it as a queued job. Admission stores
the exact request and advances both custody heads in one transaction. The
fixture signals its barrier after `admit` returns, withholds the result and kills
that writer through its original process handle. Keep existing process and HTTP
deadlines. [SQLite multi-file atomic commit](https://sqlite.org/atomiccommit.html) ·
[SQLite synchronous settings](https://www.sqlite.org/pragma.html#pragma_synchronous)

Open a fresh read-only connection before any replay. Verify the exact wire,
effect and job identity and require one queued row with no owner, attempt or
receipt. Both custody heads must match each other and differ from the original
head. Then replay the same signed wire concurrently from fresh writable
processes. Both callers must return the same job and the persisted evidence
must match the read before replay. This proof relies on the exact request and
its existing unique effect record. [HTTP Semantics on retries](https://www.rfc-editor.org/rfc/rfc9110.html#name-idempotent-methods)

Compare the original index job, dispatch binding and acknowledgement before
and after the crash and replays. The gateway must still read exact index bytes,
deny another index PUT and leave alias promotion blocked. Require one accepted
index PUT and zero alias PUTs at Distribution. The queued alias row and the
registry acknowledgement have distinct provenance.
[OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/) ·
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/)

## Tradeoffs

| Approach | Benefit | Cost |
| --- | --- | --- |
| Read durable state and replay the exact admission | Recovers the same result after process loss and avoids another custody transition. | Requires the original signed bytes and a verified current custody pair. |
| Rely on the writer's success response | Simpler caller logic. | A lost reply can leave a committed admission ambiguous. |
| Treat an admitted job as completed | Avoids waiting for a registry acknowledgement. | Could release a write hold without evidence of the original dispatch result. |

Use the established read-only gateway, signed admission and attached SQLite
witness. This rehearsal covers process loss after the local commit returns.
It uses disposable state and preserves the separate registry proof requirement.
