# Classifarr local publisher handoff design

Reviewed December 4, 2026, for the first executable slice of
[PR #602](https://github.com/cloudbyday90/Classifarr/pull/602). The queue starts
paused and accepts only synthetic `.test` registry identities. It runs through
test adapters on disposable stores.

The [v1 request and enrollment contract](classifarr-publisher-enrollment-contract.md)
defines the fields, signature bytes, and example repository pins.

## Recommended stack

1. Pin an Ed25519 key, immutable producer identity, build attempt, workflow
   revision, tag object, and artifact graph for each enrolled repository.
   Authenticate the canonical request before durable intake. GitHub's OIDC
   claim set provides the corresponding repository ID, workflow SHA and run
   fields for a future hosted issuer. [GitHub Actions OIDC reference](https://docs.github.com/en/actions/reference/security/oidc)
2. Require evidence for the exact staged repository, index, platform manifests
   and original signed build attestation before a worker takes a durable claim.
   Key version and attestation requests by destination pair, lane and version
   tag. Key `latest` by destination pair and release ID. Bind prerequisites to
   the same build attempt, graph and source proof. [SLSA build provenance](https://slsa.dev/spec/v1.2/build-provenance)
3. Serialize one active or held request per repository pair. Record one
   durable permit per provider and verify the provider state independently.
   Preserve the signed intake and each provider's outcome. Exact replays read
   the saved status. Conflicting submissions or lost replies require review.
   This follows W3C guidance to retain versioned provenance and preservation
   information. [W3C Data on the Web Best Practices](https://www.w3.org/TR/dwbp/)
4. Commit state and its chained head together in two on-disk SQLite files
   using attached rollback journals. Keep a current witness when restoring a
   queue snapshot. Refuse admission and dispatch if the lineage, head or trust
   pins differ. [SQLite ATTACH](https://www.sqlite.org/lang_attach.html)
   [SQLite atomic commit](https://www.sqlite.org/atomiccommit.html)

## Tradeoffs

| Approach | Benefit | Cost |
| --- | --- | --- |
| One durable, paused-by-default queue | Consistent replay and ownership across version images, attestations, and alias updates | Adds an explicit operator gate and durable state |
| Separate durable provider permits | Retains the outcome of a partial promotion and bounds what needs review | A lost reply can leave the target held even when the provider completed the write |
| Attached current witness for the local rehearsal | An earlier or divergent queue file is refused when the witness stays current | Both files require a reliable local filesystem. Restoring or replacing both files together defeats this check |
| Hosted admission and PostgreSQL custody | Could support independent workers and durable failover once effective grants and fencing are proven | Requires isolated credentials, a trusted restore witness and separately qualified drain and recovery |

Pause blocks new provider permits and allows intake. A permit already issued can
finish and record its outcome. Treat a crashed invocation as unresolved until
there is independent drain and registry evidence. The local worker verifies
the staged evidence and provider readbacks through injected test adapters.
Live transport, credentials, recovery, publication and release automation
require separate qualification.
