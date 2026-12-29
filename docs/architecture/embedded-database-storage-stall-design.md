# Slow Storage Must Not Stop Classifarr

Date: 2026-12-29. Replaces the recovery window and the periodic `pg_ctl status`
helper of the [monitor design](embedded-database-monitor-design.md), the adoption
budget of the [lifecycle design](embedded-database-lifecycle-io-design.md) and the
stage timings of the [probe diagnostics](embedded-probe-diagnostics-design.md).

## Problem

One stall of about four seconds on the storage of the data folder stopped a
healthy application and a healthy database. The container then stayed down for
ten and a half hours, because its host does not restart a container that ended by
itself. An earlier outage had the same cause.

The monitor read `postmaster.pid` every five seconds. A read that hangs in the
kernel cannot be cancelled, so the cancellation could not be confirmed, and the
fifteen-second recovery window did not apply: the supervisor gave up after four
seconds with `database_probe_exit_unconfirmed`.

The rule was wrong, not only its numbers. No answer from the storage says nothing
about the database, and stopping does not repair storage.

## Decision

Stop only on evidence that the database is gone or replaced.

| What the supervisor sees | What it does |
| --- | --- |
| The database process has ended (`/proc/<pid>/stat`: absent, zombie, or another start time) | Stops at once: `database_process_ended` |
| `postmaster.pid` is absent, twice in a row | Stops: `database_lock_missing` |
| `postmaster.pid` names another process, or is not a plain file, twice in a row | Stops: `database_lock_changed` |
| No answer, a read error, or no free file handles | Keeps running, reports it, and looks again |

Between two contradicting reads there may be uncertain answers. They neither
confirm nor clear the first one.

- `/proc` does not depend on the storage of the data folder, so a database that
  dies during a stall is still noticed within one round. The start time guards
  against a reused process number.
- There is at most one unfinished read. It is waited for, never repeated, and has
  no time limit while the process runs. One hung read holds one of the four worker
  threads of the supervisor; repeating it would use them all.
- Adoption at the start waits up to 60 seconds and repeats a failed status helper
  every second. Before, one slow read at the start ended the container.
- A stop from outside waits up to ten seconds for an unfinished read. If it stays
  unfinished, no further database command is sent, and the end of the container
  ends PostgreSQL. It then replays its write-ahead log at the next start.
- The image-index and queue helpers follow the same rule: a helper that does not
  end is left alone and gets no further work. It no longer stops the application.

### Ending the process

In Node.js, `process.exit()` waits for worker threads. With a read that hangs in
the kernel, the supervisor announced its end and did not end, so the host's restart
policy never saw it. `embeddedProcessEnd.mjs` therefore ends the process with
`SIGKILL` when the exit code is not zero and a file operation is unfinished.
Node.js still lists an operation at the moment when it finishes, so the process looks
again for up to half a second. Without that, every failed stop ended with exit code 137.
Everything that has to be saved is saved before.

### Starting again after a crash

A killed PostgreSQL leaves its lock file behind. In a new container, process numbers
start again from one, so the old number can belong to a background thread of the start
helper. PostgreSQL then takes it for a live server and refuses to start. The existing
[exception for such threads](postgres-startup-pid-reuse-design.md) covered four of ten.
It now covers all of them.

### Telling the operator

The container log keeps the exact times. Two things also reach the Logs page:

- A stall of more than three seconds becomes one warning, at most one an hour. It
  closes itself when the check works again. The supervisor sends the application a
  fixed 18-byte notice through a one-way pipe; it carries codes and times only.
  A stall that goes on is sent every five minutes, so it is reported even when it began
  within the hour of an earlier entry. After the first good check of a start, and then
  once an hour, a notice proves that the check works. It closes what a restart during a
  stall or a failed close left open.
- The end of the database or of the main process leaves a small note in the data
  folder. The next start turns it into one error entry and deletes the note after the
  entry was saved. Writing the note takes at most two seconds, so it is lost when the
  storage stays silent. A stop from outside, a confirmed restart for a restore, failed
  schema maintenance and a failed start of PostgreSQL leave no note.

## Alternatives

| Option | Why not |
| --- | --- |
| A longer recovery window | The next longer stall has the same result. No length is right, because time is not evidence. |
| Restart PostgreSQL inside the container | Slow storage makes this worse, and a second owner of the data folder is the danger that the checks exist for. |
| Force a restart policy in the Unraid template | It hides the cause, and the template must not take this choice from the operator. The guide explains the option. |
| Ask the database with SQL | A busy database is not a dead one. The health endpoint already covers readiness. |

## Limits

- Process liveness is not SQL readiness. During a stall, requests that need the
  database wait or fail, as they do on any slow disk.
- If the whole host stops answering, no process can report it.
- The kernel decides whether a hung read can be interrupted. If it cannot, for example
  because a FUSE daemon has already taken the read over, even `SIGKILL` ends the process
  only when that read ends. The rehearsals use a read that can be interrupted.
- When PostgreSQL itself fails to start, the entrypoint prints diagnostics from the
  same data folder and can wait there for silent storage.
- An application that is still starting has its own limits for the database. A long
  stall at that moment can end it.
- A lost data folder with a living PostgreSQL process shows as read errors, not as
  evidence. PostgreSQL ends itself when it finds its lock file gone or cannot write,
  and the process check then sees that.

## Verification

`npm run docker:smoke:postgres-monitor` blocks a real read in the real image and
covers: a read that never repeats and recovers, a database killed while a read
hangs, a stopped database, a stop from outside with and without an answer, and data
that survives every start. `npm run docker:smoke:postgres-lifecycle` adds a start
that waits twelve seconds for its first read.

Sources: [libuv: only queued requests can be cancelled](https://docs.libuv.org/en/v1.x/request.html),
[`/proc/pid/stat`](https://man7.org/linux/man-pages/man5/proc_pid_stat.5.html),
[Kubernetes on probes and cascading failures](https://kubernetes.io/docs/concepts/workloads/pods/probes/),
[Docker restart policies](https://docs.docker.com/engine/containers/start-containers-automatically/).
