# OCI supervisor exit journal design

Reviewed December 4, 2026. The [observer loss rehearsal](classifarr-oci-observer-loss-outcome.md)
showed that an exit signature lost before it was saved leaves the gateway owner
held. This slice qualifies a separate journal and allows a fresh coordinator to
recover an observation that the supervisor already committed.

## Recommendation

Use a disposable Linux container with a private loopback network, read-only
fixture source, a disposable disk volume, and separate numeric identities for
the supervisor, gateway and coordinator. The trusted fixture bootstrap forks the
fixed gateway child under its own UID and drops to the supervisor UID before
opening the key or journal. Both processes receive the same root-owned,
read-only launch binding. The supervisor checks that the observation names the
exact grant before launching, and the child confirms that grant at readiness.
The gateway and coordinator must both be denied key reads and journal writes.
Give the coordinator read-only journal access.
[Docker container settings](https://docs.docker.com/reference/cli/docker/container/run/) ·
[Node.js process identity](https://nodejs.org/api/process.html)

The supervisor signs versioned, canonical, grant-bound bytes only after the
exact child reports a clean `close`. The local custody encoding preserves
integer generations, Boolean checkpoint fields and array types. Use a new
authority fingerprint and observation schema for the corrected encoding.
Store one signed observation in a separate
SQLite transaction with rollback journaling and `synchronous=EXTRA`. Reopen it
and verify the bytes before reporting successful storage. Kill the supervisor
before handing its proof to authority. The signing key and SQLite journal have
different access rules. [Node.js child process events](https://nodejs.org/download/release/latest-v24.x/docs/api/child_process.html) ·
[RFC 8032](https://www.rfc-editor.org/info/rfc8032/) ·
[SQLite durability settings](https://www.sqlite.org/pragma.html#pragma_synchronous)

A fresh coordinator gets its expected observation from the current authority.
It verifies the stored bytes and signature using the key pinned at enrollment,
then submits the signature through the same witnessed authority import and
retirement checks. Explicit recovery must name the same outstanding grant.
Absent, incomplete, changed or mismatched evidence leaves the owner held. A
second coordinator still has to win the ordinary successor reservation. Keep
gateway exit and registry acknowledgement as separate evidence.
[SQLite multi-file atomic commit](https://www.sqlite.org/atomiccommit.html) ·
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/)

## Tradeoffs

| Approach | Benefit | Cost |
| --- | --- | --- |
| Direct observation commit in authority | One durable transition and fewer privileges to provision. | The observer needs an authority write path at the moment it saves evidence. |
| Separate signed journal with read-only handoff | The coordinator can recover evidence after the supervisor exits, and the supervisor needs no authority database access. | Adds a key, a journal and a second durable boundary. Losing the observer before its journal commits leaves the owner held. |
| Infer exit from listener or service-manager status | Easy to inspect during restart. | Status cannot bind a clean child exit to the current grant. |

The identity rehearsal uses actual Linux filesystem permissions and a synthetic
gateway listener. Existing Distribution rehearsals exercise registry write holds
separately. Deployment packaging, host administrator resistance, and persistence
across loss of the journal volume need separate qualification.
