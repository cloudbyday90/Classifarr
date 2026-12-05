# OCI predecessor exit evidence design

Reviewed December 4, 2026. The coordinator restart rehearsal leaves an owner
outstanding when the issuing process dies. This slice qualifies a second process
that launches and observes the actual gateway. That observer can record its
exit after the issuing coordinator is gone.

## Recommendation

Pin the observer's Ed25519 public key in authority enrollment and bind it to the
generation when reserving the observed launch. Keep its private key in the
sibling process that forks the gateway. On a clean `close`
event from that exact child, sign a versioned observation bound to the authority
lineage, enrollment, generation, owner, and complete grant digest. Save the
signature through the existing SQLite authority and witness transaction.
[Node.js child process events](https://nodejs.org/download/release/latest-v24.x/docs/api/child_process.html),
[RFC 8032](https://www.rfc-editor.org/rfc/rfc8032.html)

A fresh coordinator can retire the outstanding owner only after re-verifying
the saved signature against the current reservation. The same evidence cannot
retire a later generation. A missing record, signaled exit, or lost observer
before commit leaves ownership outstanding. Retiring the owner and reserving
the next generation both use the witnessed write transaction. A competing
coordinator must still acquire the next reservation independently.
[SQLite transaction semantics](https://www.sqlite.org/lang_transaction.html),
[SQLite atomic commit](https://www.sqlite.org/atomiccommit.html)

Record process exit separately from registry acknowledgement. A lost OCI reply
can leave an index visible while the application still lacks durable evidence
about how the operation completed. Exit evidence clears only gateway ownership.
The publisher journal continues to govern admission and recovery of that write.
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/),
[OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/)

## Tradeoffs

| Approach | Benefit | Cost |
| --- | --- | --- |
| Keep the original coordinator as the only observer | Fewer processes and trust inputs | A coordinator crash loses the observation path. |
| Enroll an independent parent and retain its signed observation | Exact child identity survives coordinator loss. The recorded exit survives observer loss. | The observer must enroll before launch. Losing it before commit can leave a target held. |
| Infer exit from elapsed time, a PID, or an unused port | Easy to check from a restarted process | None establishes that the exact enrolled child exited. |

The rehearsal uses private IPC, disposable custody databases, and a loopback
registry. It assumes the fixture controls process launch and file access.
Separate operating-system accounts and deployment custody are future work.
