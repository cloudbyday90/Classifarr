# Classifarr alias receipt publisher design

This design covers the Docker Hub `latest` alias in the shared promotion
service. It extends Classifarr's signed v1 evidence and keeps GitHub release
publication and registry promotion as distinct activities. The comparison
below reflects the repository and official sources reviewed December 2, 2026.
[Receipt wire contract](../operations/classifarr-release-receipt-v1.md) ·
[W3C PROV data model](https://www.w3.org/TR/prov-dm/)

## Registry writer inventory

| Tracked writer or path | Docker Hub mutation | Treatment |
| --- | --- | --- |
| Tagged CI image build | Pushes version tags before GitHub creates the release. Metadata explicitly disables `latest`. | Needs a separate way to bind an immutable release identity before the write. |
| Automatic promotion | Invokes the shared promotion from the accepted release workflow. | Candidate for the alias publisher. |
| Manual promotion | Tag-scoped dispatch invokes the same job and promotion service. | Shares the same authorization, concurrency group, and alias evidence rules. |
| Automatic and manual Docker Hub cleanup | Delete old tags after excluding `latest`. | Account for tag retention and credentials, outside the alias event contract. |
| Reruns | Re-enter the original writer path. | Require a fresh authorization and ancestry check, with the same operation ID for the same release and target. |

Repository inspection establishes the paths above. Hub users, tokens, and
external automation with write access require a separate inventory before
activation. The current GitHub concurrency group serializes its enrolled
workflows. External registry writers are outside its scope.
[CI pipeline](../../.github/workflows/ci.yml) ·
[Shared promotion workflow](../../.github/workflows/promote-published-release-image.yml) ·
[GitHub concurrency](https://docs.github.com/en/actions/concepts/workflows-and-actions/concurrency)

## Options and recommendation

| Option | Benefit | Cost |
| --- | --- | --- |
| Continue to use the existing promotion artifact | Preserves useful bounded failure diagnostics. | An overwritten runner file uploaded at the end cannot prove an exclusive pre-write claim. |
| Qualify an opt-in publisher against a disposable store and synthetic registry | Exercises the existing promotion service and isolates interruption and acknowledgement behavior. | A scratch store proves local behavior. Hosted durability and writer coverage require their own qualification. |
| Implement and enable hosted storage now | Would establish end-to-end remote evidence sooner. | Requires a reviewed storage destination, signing-key custody, access restrictions, and recovery rules. |

Use the existing promotion service with an explicit injected publisher
configuration for local qualification. Require independently verified
release and platform evidence, then preserve both registries' preflight,
ancestry checks, and native pull checks. Use the existing content-verified
graph and signed receipt codecs. The new entry point is the service's
explicit dependency configuration. Registry adapters complete synchronously
and report failed writes or verification by throwing.
[OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/) ·
[Docker Buildx index creation](https://docs.docker.com/reference/cli/docker/buildx/imagetools/create) ·
[GitHub immutable release verification](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/secure-your-dependencies/verify-release-integrity)

## Claim, result, and recovery

- Bind the immutable release, exact index and two platform digests, source
  revision, and target from independently verified inputs. Each live
  invocation generates its own attempt. Each phase has one immutable slot
  under the stable operation ID. Store creation must be atomic and return a
  definitive win. Read back the exact signed bytes of intent and start
  before allowing a registry effect.
- A missing or uncertain start acknowledgement holds the operation. Even
  an exact readback at that point establishes persistence only. Reopen a
  started, incomplete, conflicting, or unconfirmed chain as a hold.
  Recovery never infers a prior result from the current tag or a later count.
- A confirmed result records the first independently verified Docker Hub
  alias and index graph. Attempt each original measurement once. A missing
  count yields a gap. An unchanged alias yields no sample. Read back an
  exact saved result to settle a lost result acknowledgement.
- Persist the Hub result before continuing through the normal native pull
  and GHCR path. Once the complete Hub result is trusted, verify the
  current alias and graph before resuming existing checks. Use the saved
  count and signed bytes on replay. A GHCR failure retains its own failure
  and the original Hub evidence.

Qualify the create-only store contract with disposable SQLite and inert
registries. For hosted activation, separately prove a shared durable
store, a serialization boundary for different releases targeting one
alias, narrow key and writer permissions, exact readback after a lost
acknowledgement, and operator recovery for incomplete claims. Git refs
remain a candidate. The create, update, and delete permissions and any
ruleset bypass actors need direct qualification.
[SQLite atomic commit](https://www.sqlite.org/atomiccommit.html) ·
[Git references API](https://docs.github.com/en/rest/git/refs?apiVersion=2022-11-28) ·
[GitHub rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets) ·
[Docker Hub repository pull count](https://docs.docker.com/reference/api/hub/latest/schemas/repository_list_entry/)
