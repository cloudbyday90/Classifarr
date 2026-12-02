# Runbrace release receipt contract outcome

On December 2, 2026, GitHub listed only draft PR #601. Its exact head
`d07254f94e84e15bf49b0b38bb39dea0ecaf0693` proposed the handoff in a single
document. The first implementation qualified the contract on Classifarr
`main`. The draft remains open. GitHub listed zero open Dependabot PRs.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601) ·
[Design](runbrace-release-receipt-contract-design.md)

The corpus pins 34 sequences and 34 original envelopes or bounded
rejection inputs. Node and the independent Python/OpenSSL verifier
check the same bytes. The expected identities include adjacent counts
above JavaScript's safe integer range and the unsigned 64-bit maximum
as an exact release ID. Both readers require the pinned Ed25519 key,
the canonical signed subject, a single attempt, and exact predecessor
hashes. They distinguish missing observations and unknown results from
a confirmed digest change. The corpus file has SHA-256
`9a47c3e7e09facee0b98dab2b110094065e231a7a2ca8a6a26514857605453cb`.
[Wire contract](../operations/runbrace-release-receipt-v1.md) ·
[Synthetic corpus](../../scripts/fixtures/runbrace-release-receipt-v1.json)

The existing tooling gate runs the Node tests. Local qualification ran
the same corpus in Python 3.14.5 and OpenSSL 4.1.0, with and without
Python optimization. Python uses OpenSSL for signature verification and
temporary files for synthetic inputs. Publisher credentials, release
workflows, and the installed Runbrace collector are outside this local
evidence.
[Node conformance suite](../../scripts/__tests__/runbrace-release-receipt.test.mjs) ·
[Python conformance suite](../../scripts/__tests__/runbrace-release-receipt-conformance.py) ·
[OpenSSL Ed25519 verification](https://docs.openssl.org/4.0/man1/openssl-pkeyutl/)

Next, qualify this corpus in a disposable copy of the installed Runbrace
reader with a scratch database. Verify repeat intake across restart,
mixed attempts, and lost acknowledgements before qualifying an alias
promotion publisher. The existing version-tag job pushes before GitHub
creates the release. Its live writer needs a separate design for the
pre-write release and image identity.
[Current CI workflow](../../.github/workflows/ci.yml)
