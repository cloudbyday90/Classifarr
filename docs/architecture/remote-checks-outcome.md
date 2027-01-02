# Remote checks: outcome

Measured on 2027-01-01 with a GitHub Codespace (4 cores, 16 GB of memory, Ubuntu 24.04, standard image) for commit
`6cd152bfa` with this change on top. The [design](remote-checks-design.md) describes how it works.

## Results compared with GitHub

| Check | Codespace | GitHub | Time on the Codespace |
| --- | --- | --- | ---: |
| `static` | 31 of 31 steps passed | the same steps passed | 1.5 min |
| `server-unit` | 67,077 passed | 67,077 passed | 6 min |
| `client-unit` | 8,790 passed | 8,789 passed | 4 min |
| `integration` | 5,588 passed, 1 skipped | 5,588 passed, 1 skipped | 17 min in four parts |

One client test looks at every JSON file of the project, so `checks.json` adds one test.

## Time and machine size

| Integration tests | 4 cores |
| --- | ---: |
| one part | 30 min |
| two parts side by side | 20 min |
| four parts side by side | 17 min |

| All four checks, with four parts | 4 cores | 8 cores |
| --- | ---: | ---: |
| time | 28 min | 18 min |
| core-hours | 1.9 | 2.4 |

Four cores stay, because the included hours are the limit and not the waiting time.

After a change of a few files, the chosen tests were done 15 seconds after the command was started. This computer
spent 4 seconds of processor time and 5 MB of writing on it. Switching the machine on takes about 15 seconds.

## Faults that were tried

| Situation | Result |
| --- | --- |
| a broken test | exit code 1, with the name and the message of the test |
| a new, a renamed and a deleted file, not committed | tested in exactly this state |
| a new file named like a key | exit code 2, nothing was sent |
| no internet | exit code 3 after 2 seconds, no test started on this computer |
| the connection was cut | the job went on, and its result was fetched afterwards |
| cancelling, and a time limit that is too short | exit code 4, no container and no test process was left |

## Found and corrected during the trial

- **The address of test databases.** A Codespace is a container itself. Testcontainers then names the address of the
  Docker network instead of `localhost`, and two integration tests refuse that. The runner now sets the address.
- **A cut connection was not noticed.** SSH for Windows leaves its helper program running, and the helper held the
  output open, so the command waited for ever. It now waits at most three seconds for the output to close, and ends
  the helper together with the connection.
- **Renamed key files were sent.** Only exact names such as `credentials.json` were refused. Data files whose name
  contains a word like "secret" or "api-key" are refused now too.

## Known limits

- With 8 cores, the integration test "goes on where it stopped, after a pause and after a restart" failed once. It
  expects a pause, but a thread that calculates fast enough finishes while the pause is still being saved. A longer
  delay at that point gives the same failure on 4 cores. The application is not affected. The test now waits for each save.
- The count of machine time is an estimate. It is a little too high, because GitHub starts its machines ahead of time.
- GitHub changes the size of a Codespace in 5 to 10 minutes. It cannot be used meanwhile.
