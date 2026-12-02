# Classifarr alias receipt publisher outcome

On December 2, 2026, the shared image promotion service gained an opt-in
Docker Hub evidence path. The shipped workflow still uses its existing entry
point. The local qualification injected a create-only store, disposable
Ed25519 keys, and a synthetic registry command adapter. The service used
the existing v1 receipts, checked both attested platform manifests and
configs, and preserved the existing native pulls and final alias checks.
[Design and writer inventory](classifarr-alias-publisher-design.md) ·
[Publisher module](../../scripts/lib/dockerHubAliasReceiptPublisher.mjs) ·
[Promotion service](../../scripts/lib/releaseImagePromotion.mjs)

## Local qualification

| Case | Verified behavior |
| --- | --- |
| Competing invocations | Independently opened SQLite connections contended for one immutable operation. One invocation performed the Hub mutation. |
| Process loss | Separate processes stopped after committing intent, start, a synthetic registry effect, and result. Reopening the store held unfinished work. A saved verified result could be read and rechecked. |
| Lost acknowledgement | An uncertain intent or start held. An exact saved result could settle a lost result reply. An absent result also held when the synthetic alias already showed the requested digest. |
| Invalid evidence | Differing readback, unexpected platform or config, conflicting source, and independent alias movement blocked writes or continuation. An asynchronous verification could only leave an unconfirmed result. |
| Counts and no-op | Preserved adjacent decimal counts above JavaScript's safe integer range. A failed count yielded a gap. An unchanged alias yielded no count sample or registry write. |
| Partial promotion | The signed Hub result existed before the Hub native pull and GHCR update. A GHCR failure preserved that evidence. A successful rerun rechecked the Hub alias and wrote only GHCR without resampling. |

The test store used SQLite `synchronous=EXTRA` and a unique key on operation
and phase. The subprocess checks exercise process loss on local storage.
Hosted runner replacement, cross-release serialization, and external writer
coverage need independent evidence.
[Local regression suite](../../scripts/__tests__/docker-hub-alias-receipt.test.mjs) ·
[SQLite durability settings](https://sqlite.org/pragma.html#pragma_synchronous)

All 19 publisher tests and 75 existing promotion, authority, workflow, and
security tests passed. The v1 corpus also passed in normal and optimized
Python. The review used inert registry commands throughout.

## PR intake and next step

GitHub listed only draft PR #601 at
`822002ea47ca1672bdc74f3999e2007aed712ce1`. The branch contains a design
document and its phase-one implementation is on `main`. The PR stayed open.
GitHub listed zero open Dependabot PRs.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601) ·
[Phase-one outcome](classifarr-release-receipt-contract-outcome.md)

The hosted-store follow-up qualified exclusive creation, exact readback
after interruption, and update and delete protection for a disposable
namespace. Confirm which identities can mutate `latest` and establish
target-wide admission across releases before enabling a production
adapter. Qualify version tags and cleanup separately because they have
different authority and timing boundaries.
[Hosted qualification outcome](classifarr-hosted-receipt-store-outcome.md)

The later opt-in admission path holds the paired target on GHCR failure.
The saved Hub result remains readable, and a new invocation cannot use
it to continue registry writes.
[Alias admission outcome](classifarr-alias-admission-outcome.md)
