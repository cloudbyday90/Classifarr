# Classifarr registry dispatch journal outcome

On December 2, 2026, the local prototype qualified a durable journal for
the Docker Hub and GHCR `latest` aliases. The public provider documentation
describes credential controls and current registry state. The reviewed
interfaces provided no authoritative outcome for all manifest requests from a
previous writer. The journal can account for requests admitted through an
exclusive future gateway.
[Design and source review](classifarr-registry-dispatch-journal-design.md)

Disposable SQLite and a loopback HTTP fixture verified these outcomes.

- Each manifest PUT reached the listener only after the matching reservation
  was durable. Exact `201` and digest replies acknowledged their own slots.
  A fresh connection could read the fenced proof for both registries.
- A fence blocked new dispatch while an admitted response was pending.
  A fence committed during acknowledgement preserved the valid response
  without another PUT. Admission could settle only after the old journal
  was fenced and every admitted request was acknowledged.
- A dropped reply, a transport deadline followed by a late reply, a wrong
  digest, and an unexpected status all left the writer held. A process exit
  immediately after reservation also left the slot unresolved on reopen.
- A lost reservation reply prevented the network call. A lost local
  acknowledgement after commit was confirmed by reading the exact slot.
  Historic unjournaled claims and malformed stored records supplied no proof.
- The existing reconciler consumed the journal proof alongside a synthetic
  signed Hub result and synthetic independent alias and platform reads. Its
  audit recorded the per-registry proof hashes.

[Local regression suite](../../scripts/__tests__/release-alias-dispatch-journal.test.mjs)

The tooling suite passed 253 tests, including the 12 journal cases, with
one Linux-only case skipped on Windows. The release and security suite
passed 75 tests. The signed v1 receipt corpus passed in normal and
optimized Python modes. Workflow lint, Markdown lint, and copyright
checks passed.

GitHub listed only draft PR #601. Its receipt contract is already on `main`.
There were zero open Dependabot PRs and no separate patch to adopt locally.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)

The recommended next step is to design exclusive hosted credential custody
and a shared durable store that enrolls the writer atomically. Inventory every
writer of either mutable alias before qualifying authenticated transport and
the hosted path on synthetic targets. A shared gateway makes admission and
closeout auditable and adds an operational dependency. Requests with missing
replies continue to hold the target until authoritative evidence resolves
them. This batch used loopback HTTP and a disposable store. Hosted recovery
remains disabled.
