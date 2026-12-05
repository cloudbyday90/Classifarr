# OCI custody freshness checkpoint outcome

On December 5, 2026, a disposable Linux amd64 runner used Node 24.22.3 from
`sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5`
and authenticated Distribution 3.1.2 from
`sha256:52b489ad8e6f40d1a676702e3ce398ec796ce38f08fbb786e1f324baa12d84b8`.
[Design and tradeoffs](classifarr-oci-custody-freshness-design.md)

| Check | Observed |
| --- | --- |
| Independent checkpoint | The checkpoint occupied a separate volume under a distinct Linux UID. The gateway and covered admission writer could read the enrolled checkpoint and could neither open it for writing nor create a file beside it. |
| Lost writer reply | The admission writer verified the pending intent, committed the alias job and was killed before reporting success. The checkpoint remained pending before and after that commit. The gateway returned 503 for authenticated index and alias GETs and a repeat index PUT. |
| Both copies restored | SQLite restored both files to the same older generation. The gateway refused forwarding while the checkpoint was pending and again after it was finalized. The checkpoint writer refused to finalize against the older pair, and also refused an incorrect expected head with the current pair present. |
| Exact recovery | The trusted controller retained the verified post-commit head in memory. The checkpoint writer independently rechecked the signed alias job and unchanged held dispatch before advancing. The gateway resumed serving exact index bytes with the current pair and refused both one-sided mismatches. |
| Registry evidence | Distribution logged only the seven expected index GETs and five expected alias GETs outside the denied windows. It counted one attempted and accepted index PUT and zero alias PUTs. The original dispatch remained held without its acknowledgement. |

The rehearsal withholds checkpoint finalization after real custody writer loss
while the trusted controller survives. It covers one serialized admission.
The checkpoint remains pending when the controller lacks trusted completion
evidence. Run the case through `npm run test:local:protected-supervisor` with
both pinned images cached locally.

All 26 integration cases passed with two test files running at a time. The
receipt conformance gate passed 156 Node and six Python checks.

## Next recommendation

Retain independently authenticated evidence of the exact admission completion
before attempting checkpoint finalization. Kill the controller at that
boundary and test whether fresh controllers can finish the same transition.
Keep the checkpoint pending when completion evidence is absent or points to
another operation.
