# Remote checks

`npm run check:remote` runs the heavy checks of this project on a private Linux machine instead of the computer
where the code is written. It tests the present state of the working folder, including files that are not committed.
Nobody has to use it: without the settings below, every other command of the project behaves as it always did.
The measured times and counts are in the [outcome](remote-checks-outcome.md).

## Use

```text
npm run check:remote -- <check ...> [--files <test file ...>] [--timeout <minutes>]
npm run check:remote -- status | stop | cancel <job> | result <job>
```

| Check | What runs | Time limit |
| --- | --- | ---: |
| `static` | lint, types, unused code, migrations, documentation and the tests of the tools | 10 min |
| `server-unit` | the server unit tests, or the files named with `--files` | 25 min |
| `client-unit` | the client tests, or the files named with `--files` | 15 min |
| `integration` | the integration tests with PostgreSQL in Docker, or the files named with `--files` | 45 min |

The list with the exact commands is `scripts/remote-checks/checks.json`. A check only uses commands that the project
already has. It never skips or repeats a test to make it pass.

| Exit code | Meaning |
| ---: | --- |
| 0 | All checks passed. |
| 1 | At least one check failed. |
| 2 | Refused before anything was sent, for example because a new file looks like a key. |
| 3 | The machine or the connection is at fault. This is not a test result. |
| 4 | Cancelled, or a check took too long. |

The result and the logs are in `.tmp/remote-checks/<job>/`. A result is a development aid. It is never evidence for a
release; GitHub's own checks stay the deciding ones.

## How it works

1. The command copies the Git staging area to a temporary folder, adds all changes there and writes one unsigned
   commit into that folder. The repository, its staging area and its branches stay untouched. Ignored files are left
   out. New files named like a password or key, or larger than 5 MB, stop the command.
2. Git sends the missing objects over SSH to a store on the machine.
3. The machine checks the commit out, compares its tree number, installs packages if their description changed, and
   runs the checks. Jobs run one after the other. The integration tests run in four parts side by side, each with its
   own database server; files chosen with `--files` stay together.
4. The job does not depend on the connection. After an interruption the command connects again, and `result <job>`
   fetches a result later.
5. Time limits and `cancel` end all processes of a check and remove the test containers it started.

The checks see a short, fixed list of environment values. The access token of the machine is not among them.

| File | Task |
| --- | --- |
| `scripts/remote-check.mjs` | the command: options, output, exit codes |
| `scripts/remote-checks/snapshot.mjs` | the temporary commit and the rules for refused files |
| `scripts/remote-checks/transport.mjs` | sending, following, connecting again |
| `scripts/remote-checks/runner.mjs` | the part that runs on the machine; it is sent along with every call |
| `scripts/remote-checks/codespace.mjs` | the only file that knows GitHub Codespaces |
| `scripts/remote-checks/ledger.mjs` | the count of machine time per month |
| `scripts/local-heavy-work.mjs` | the optional block for heavy test runs on this computer |

## Set up a machine

1. On GitHub, open the billing settings and make sure nothing can be charged: either no payment method is stored, or
   there is a Codespaces budget of $0 with "Stop usage when budget limit is reached".
2. Create a **private** repository that is used for nothing else, and one Codespace in it with the standard image and 4 cores.
   The access token inside a Codespace can write to its repository, so it must not belong to this project.
3. Give the GitHub command line tool the `codespace` permission: `gh auth refresh --scopes codespace`.
4. Name the repository and your monthly allowance in the Git settings of your checkout:

   ```text
   git config classifarr.remoteChecksRepository <owner>/<repository>
   git config classifarr.remoteChecksCoreHours 120
   ```

5. Optional: `git config classifarr.heavyChecks remote` stops whole test suites and integration tests on this computer
   and names the remote command instead. Setting `CLASSIFARR_LOCAL_HEAVY=allowed` permits a single run.

The command counts the machine time itself, because GitHub shows it only on the billing page. It warns after two
thirds of the allowance and starts nothing more when one ninth is left.

## Remove it

Delete the Codespace, its repository and the three Git settings. Nothing else depends on them.

## Decisions

- **The whole checkout runs on the machine**, not only its containers. Several scripts mount local folders, and the
  integration tests accept no remote Docker address without encryption.
- **A Git snapshot instead of a copied folder.** Only changes travel, ignored files cannot leave the computer by
  accident, and the tree number proves what was tested.
- **No self-hosted runner.** The repository is public, and a pull request could run its code there.
- **The block is a setting of one computer.** Contributors must be able to run `npm test` without any of this.
