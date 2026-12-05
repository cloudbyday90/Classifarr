# OCI custody evidence inventory design

The [observer loss rehearsal](classifarr-oci-custody-observer-loss-outcome.md)
left the gateway held when the observer died after admission and before
saving its receipt. This follow-up inventories the surviving records in that
disposable path. It uses the existing observer crash, gateway, and SQLite
backup and restore helpers.

Run a fresh verifier under a dedicated Linux UID with no capabilities and
with the fixture's shared read group. Load the same root-owned enrollment
at each observation, pin the custody and checkpoint file identities, and use
read-only SQLite connections. Check that the verifier cannot write the files
or their parent directories and cannot read the signer key. Check who owns the
files and directories. The coordinator performs the real restore separately.
Verify distinct Docker volume mounts for custody, checkpoint, and completion
journal. This establishes fixture access and restore boundaries.

| Record | Check | Authority |
| --- | --- | --- |
| Sealed enrollment | Verify the exact alias request and the original index request against the enrolled signer and custody files. | The bootstrap supplies the enrollment. The signature identifies the requested operation. |
| Queue and SQLite witness | Read both heads and the exact queued alias or its absence. Validate the original held index job and undrained dispatch against the pending intent. | The coordinator writes both files in one SQLite transaction and can restore both from backups. |
| Freshness checkpoint | Bind the exact pending record, previous head, and intent across every observation. | The checkpoint role owns the file. Pending records contain pre-admission evidence. |
| Completion journal | Check for a row without reading its payload. A missing file, read error, or unexpected row fails the pre-insert case. | The observer owns this journal. An empty journal supplies no record that admission completed. |
| Registry and exit evidence | Reuse the held-dispatch checks, gateway refusal, and independent Distribution request counts. | They cover the original index PUT and gateway ownership. The alias admission occurs in the local custody database. |

Inventory the pending state before admitting the alias, after the real commit
and pre-insert observer death, and after restoring the two matching older
copies. The first and third observations should agree even though the histories
differ. The second should show the advanced head and exact queued job with the
same independent checkpoint and empty journal. The gateway must keep refusing
forwarding. Return a bounded comparison to the harness and keep raw rows,
signed statements, and keys out of test output. This is a serialized fixture
with the existing process limits. The verifier cannot approve recovery.

## Options and recommendation

| Approach | Benefit | Cost |
| --- | --- | --- |
| Inspect an advanced pair once | Shows what the local database reports after the crash | Leaves the effect of a coherent restore untested |
| Compare three states with read-only access | Shows which observations survive and which histories agree | Adds a backup and restore cycle to the disposable run |
| Add a new signing or recovery path now | Could improve availability if it had independent commit evidence | A later signature over writer-controlled state cannot establish the missing history |

Use the read-only comparison, observed ownership, and real restore as the
qualification. SQLite documents atomic updates to attached rollback-journal
databases and copying a snapshot into an existing destination. W3C PROV
associates evidence with the activity and agent that generated it. TUF's use of
previously trusted metadata to detect rollback informs the requirement to keep
freshness evidence outside the restored pair. Sources verified December 5, 2026.
[SQLite ATTACH](https://www.sqlite.org/lang_attach.html)
[SQLite Backup API](https://sqlite.org/backup.html)
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/)
[The Update Framework specification](https://theupdateframework.github.io/specification/latest/index.html)
