# Classifarr release registry custody outcome

On December 2, 2026, source review found one command that explicitly moves
both `latest` aliases. It serves the automatic and manual promotion paths.
Version builds and provenance publication still write to both public targets.
Both Docker Hub cleanup jobs still receive the publishing secret. The jobs'
tag filters narrow what their current code does. The provider grants remain
outside this source inventory. Astra independently confirmed the writer
inventory and the need to move the other public writers before claiming
exclusive custody.
[Custody design and source inventory](classifarr-release-registry-custody-design.md)

Disposable SQLite and two loopback HTTPS listeners exercised the existing
journal and the private transport. Each listener received one PUT containing
the exact original index, at the fixed manifest path, with its own bearer.
The journal slot existed before each request reached the listener. The
fenced journal produced drain proof once both slots had complete exact
acknowledgements. Journal rows contained no bearer values.

The tests also checked these refusal paths.

- Invalid origins, repositories, credential syntax, altered bytes, wrong
  index type, and old claims without original enrollment sent zero PUTs.
- An untrusted certificate or incorrect certificate IP blocked requests
  before the HTTP handler. A credential challenge or redirect produced no
  follow-up request and disclosed no bearer to the second listener.
- Wrong and duplicate digest headers, excessive and truncated responses,
  protocol upgrades, and request deadlines left the slot unresolved. Astra
  identified a duplicate header that could hide beyond Node's header count
  limit. The regression now checks every field within the byte limit.
  Fencing blocked a repeat after a confirmed write.

[Local transport tests](../../scripts/__tests__/release-alias-manifest-transport.test.mjs)

All 58 focused promotion, journal, and transport tests passed. The tooling
suite passed 260 tests, with one Linux-only test skipped on Windows. All 75
release and security workflow tests passed. Markdown, workflow, and copyright
checks passed. No transport fixture directories remained.

Draft PR #601 was the only open PR. Its diff contained the original design
document, and the receipt contract was already implemented on `main`. There
were no open Dependabot PRs.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)

Next, qualify the durable hosted-store contract on disposable infrastructure.
Test atomic enrollment of the claim and journal, fencing across independent
instances, and recovery from service or store interruption using synthetic
subjects. Plan provider-side access review and staging-to-public publication
before enabling the custodian. The transport reaches only loopback and does
not perform provider token exchange. Hosted recovery remains disabled.
