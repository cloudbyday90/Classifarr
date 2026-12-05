# OCI alias permit withdrawal during an eligible PUT

The [custody pause rehearsal](classifarr-oci-custody-pause-outcome.md) covered
the live pause flag. This rehearsal isolates the live write permit. It uses
the existing publisher owner, protected gateway, PostgreSQL authority,
SQLite projection and loopback Distribution registry.

1. Enroll and claim the exact alias job. Send the approved manifest with the
   valid writer credential. Wait for the one-shot gateway barrier after the
   real authority and projection have both verified the request.
2. Use the publisher's existing `hold(id, owner)` operation. Verify that the
   witnessed custody head advances, the exact job stays held with its attempt
   flag and empty receipt, custody stays unpaused, and the permit disappears.
   Replaying admission and claim must return the same held job.
3. Require the gateway to acknowledge resuming the live barrier. Both the
   in-flight request and an exact retry must return 503 without an
   authentication challenge. Recheck the authority and projection and confirm
   the held custody has stayed intact. Distribution must count zero attempted
   and zero accepted alias PUTs.
4. Use a separately initialized fixture as a positive control. Within that
   fixture, send the same credential and approved manifest before issuance
   and after the existing claim and write-start transitions. Require 503
   before issuance, then 201 and an exact digest and byte readback. Refuse a
   duplicate before settling from the readback. Require one upstream attempt
   and acceptance in total.

The held alias remains unavailable for reuse under the current custody rules.
The positive control has its own publisher lineage, authority and registry.
Reuse the existing process, body size and request limits. The barrier still
admits at most one matching request and times out after 1.5 seconds. A missing
acknowledgement, broken custody pair or missing authority fails the rehearsal.
The runner sends each probe explicitly.

## Options and recommendation

| Approach | Benefit | Cost |
| --- | --- | --- |
| Remove a permit from a mocked snapshot | Cheap predicate check | Leaves the witnessed store, live gateway and registry effects untested |
| Add a same-job reissue transition | Allows recovery in the same fixture | Requires a separate design for proving that the original attempt cannot still write |
| Use the real hold and a fresh positive control | Tests the final permit check, durable custody and registry counts | Requires two isolated fixtures and leaves same-lineage recovery for separate qualification |

Use the real hold and fresh positive control. NIST's zero-trust practice guide
supports rechecking access before forwarding an action. A fresh SQLite read
can observe the committed hold. W3C PROV distinguishes generation from
invalidation, which informs keeping the withdrawn and newly issued permits
as separate evidence. OCI specifies the manifest PUT and successful response.
Sources verified December 5, 2026.
[NIST zero-trust practice guide](https://pages.nist.gov/zero-trust-architecture/VolumeB/architecture.html)
[SQLite isolation](https://www.sqlite.org/isolation.html)
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/)
[OCI Distribution Specification](https://github.com/opencontainers/distribution-spec/blob/main/spec.md?plain=1)

This covers a hold committed before the final permit read. A hold that arrives
after the final read has a different ordering and needs separate evidence.
