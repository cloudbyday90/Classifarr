# OCI admission authority outcome

On December 5, 2026, the disposable Linux amd64 PostgreSQL 18.6 primary used
`sha256:d3e1620b530c944afa6e887d22eb899824da68e19c52024bf98f5220c88a65b2`
with `fsync=on`. The local Node 24.22.3 runner used an ephemeral loopback port
and separate generated submitter and reader credentials.
[Design and tradeoffs](classifarr-oci-admission-authority-design.md)

| Check | Result |
| --- | --- |
| Privileges and enrollment | Both logins were denied direct table access for the tested operations, schema creation, and assuming the owner role. The reader could select the projection view and could not call admission. The submitter rejected an alternate signed request, prior head, and scope. |
| Before commit | The submitter was killed while its admission was uncommitted. Separate reads before and after the exit found no event. The local projection stayed empty. |
| After commit | PostgreSQL acknowledged its commit to the submitter, which was killed before replying to the harness. A separate reader saw one exact transition. The same transition survived a forced PostgreSQL restart. Two independent exact retries returned it and the event count stayed one. |
| Rebuild and refusal | A new projection and an older SQLite restore both rebuilt the same queued alias and cursor. Repeating application was a no-op. A conflicting local head stayed untouched, and mismatched authority enrollment or wire was rejected. |

The authority is the commit boundary for the one synthetic admission. The
rehearsal used controlled sessions for local synchronous commits. It exercised
loss of the submitter's application reply after PostgreSQL confirmed commit.
The projection stores a queued alias and its cursor together. Its inspection
method exposes local rows for test assertions. Production authorization would
require a fresh verified authority result. This prototype has no registry
transport and the existing publisher and gateway remain outside it.

Run the focused cases with `npm run test:local:admission-authority`. The
affected PostgreSQL and protected gateway integration sweep passed 15 checks.
Receipt conformance passed 156 Node and six Python checks.

## Next recommendation

Connect the scoped authority to the protected publisher and gateway rehearsal.
Keep writer credentials and database sessions inside the authority. Require
an exact fresh authority read and matching projection before forwarding. Test
authority unavailability and a conflicting or older projection while the
original registry dispatch remains held. An admitted alias still needs its
independent dispatch checks before any registry write.
