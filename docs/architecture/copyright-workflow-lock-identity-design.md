# Copyright Compliance workflow lock identity design

The disposable pilot generated a reproducible lockfile for Copyright
Compliance and showed that the upstream verifier accepts owner-ID
changes when the repository ID agrees. Adopt only the pilot workflow
lock and independently compare both numeric identities. The workflow
retains its full-SHA references and `contents: read` permission.
[Pilot outcome](copyright-workflow-lockfile-pilot-outcome.md) ·
[GitHub dependency lockfiles](https://docs.github.com/en/actions/concepts/security/workflow-dependency-lockfiles)

| Option | Benefit | Cost |
| --- | --- | --- |
| Adopt the generated lock with an independent identity check | Records repository identities and detects owner drift with the existing SHA policy | Adds two public metadata requests to this workflow |
| Adopt the lock with the upstream CLI check alone | Uses a standard tool and checks supported action reachability | The tested CLI policy accepts owner-only drift |
| Keep relying on direct SHA pins | Keeps the current workflow and its checks simple | Repository ownership is reviewed separately from the workflow |

Use the first option for this two-action workflow. Generate the file with
the checksum-verified upstream `gh-actions-lock` `v0.5.1` and retain
the two SHA references. The local script validates the lockfile version,
single-workflow scope, exact direct-action membership, full commit links,
and numeric IDs. It reads repository metadata for only the reviewed
`actions/checkout` and `actions/setup-node` names. Each lookup uses a
fixed GitHub API path, a deadline, and disabled redirects. Missing or
mismatched metadata fails the check. Both the lock and the response must
match the reviewed numeric baseline so a fresh generation cannot silently
reauthorize changed repository ownership.
[Upstream tool](https://github.com/github/gh-actions-lock/releases/tag/v0.5.1) ·
[GitHub repository API](https://docs.github.com/en/rest/repos/repos#get-a-repository)

The existing Copyright Compliance job runs the checker after installing
the server's pinned YAML parser. It provides its read-only job token to
the check step and disables persistence of checkout credentials. The
check observes repository identity during the job. Checkout and setup
run before the check, and GitHub's runner applies the lock independently.
Other workflows and repository-wide policy retain their current scope.
[GitHub secure-use reference](https://docs.github.com/en/actions/reference/security/secure-use)

Test both identity mismatches, missing action coverage, wrong commits,
malformed metadata, and unavailable lookups. Verify the generated lock
with the official tool, then require a normal hosted Copyright Compliance
run on the pushed commit. Record the exact revision, lock digest, run and
attempt, and observed job steps as separate provenance evidence.
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/)
