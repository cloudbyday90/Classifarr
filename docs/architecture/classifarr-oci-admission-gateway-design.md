# OCI admission authority gateway design

Connect the [admission authority](classifarr-oci-admission-authority-outcome.md)
to the existing disposable protected Distribution rehearsal. The predecessor
still establishes a real accepted index PUT with a missing acknowledgement.
Enroll one exact signed alias admission against the resulting held publisher
head. Keep the existing publisher custody and gateway ownership checks.

PostgreSQL, Distribution, and the runner share the fixture's private loopback
network. Root bootstrap generates credentials for the disposable database.
Require SCRAM on loopback and verify each enrolled role rejects a wrong
password. Reachability of loopback supplies transport only.
The writer receives only the scoped submitter credential and commits in its
own session. A separate reader process receives only the read credential and
checks the exact enrolled event in a fresh query. It exposes one read operation
over a Linux Unix socket in its own directory. The protected gateway and
projector get the sealed scope and socket path. No database credentials cross
that boundary. The socket reply is bounded to the exact transition ID.

The gateway awaits fresh authority evidence immediately before forwarding. It
opens the local projection read-only and requires the exact queued record and
cursor. Then it rechecks the existing credentials, ownership, custody, and
dispatch rules. A lookup failure or a missing, stale, or conflicting projection
yields 503. A separate projector can rebuild from the verified result. The
gateway never repairs a projection during a request.

| Rehearsal case | Required result |
| --- | --- |
| Authority commit reply lost | Kill the submitter after commit. With the projection still empty, the gateway holds. A fresh lookup and explicit projection allow index reads. |
| Authority inaccessible after a successful read | Deny the reader login in PostgreSQL and verify the same gateway holds. Restore the login and verify exact bytes resume. |
| Conflicting or older projection | Hold while the file conflicts or contains only the older baseline. Preserve conflicting evidence and explicitly rebuild the baseline. |
| Original index dispatch | Preserve the same held dispatch and missing acknowledgement throughout. Distribution records one attempted and accepted index PUT and zero alias PUTs. |

## Options and recommendation

| Approach | Benefit | Cost |
| --- | --- | --- |
| Check only during startup | Avoids a dependency on every request | A running gateway can miss authority loss and local restores |
| Put PostgreSQL reader credentials in the gateway | Simplifies transport | Expands the gateway's database access and credential responsibilities |
| Check a fresh read through a scoped broker and compare the projection | Keeps database access separate and exercises the forwarding boundary | Adds a bounded query and measures availability through a second service |

Use the third approach in the rehearsal. PostgreSQL documents fresh committed
snapshots for Read Committed queries. RFC 9110 provides the temporary failure
status and NIST recommends enforcing access at protected resources. W3C PROV's
derivation model informs the binding between the authority event and its
projection. Sources verified December 5, 2026.
[PostgreSQL Read Committed](https://www.postgresql.org/docs/18/transaction-iso.html)
[PostgreSQL SCRAM](https://www.postgresql.org/docs/18/auth-password.html)
[Docker networking](https://docs.docker.com/engine/network)
[RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html)
[NIST SP 800-207](https://www.nist.gov/publications/zero-trust-architecture)
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/)

This qualifies one held target and separate admission, projection, and
forwarding steps. It leaves the single primary and an interval between the
authority check and remote exchange. A protected alias write still requires
the existing dispatch controls and separate qualification.
