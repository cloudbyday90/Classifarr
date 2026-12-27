# Giving up a move, and moving shows without a saved TVDB ID

Date: 2026-12-27. Status: implemented. Extends the
[move recovery design](reclassification-move-recovery-design.md). No migration.

## Problem

A move to another library is saved in a journal before anything happens, and is checked until it is proven to be
finished. Two situations had no way out:

- **A move that cannot be proven.** No screen listed it and nothing could end it. Until then the title could not be
  corrected, marked right or moved again, and its Radarr/Sonarr item and folders stayed reserved. A repeated request
  only repeats the checks; it never copies. A move whose Radarr or Sonarr never comes back was checked every hour for
  ever. A move that stopped because its title changed kept the title from ever being moved again.
- **A show without a saved TVDB ID.** Sending a show to Sonarr looks the ID up at TMDB and does not save it. A move
  read only the saved ID, so it refused shows that Classifarr itself had sent.

## Where a move can stop

"Old" and "new" are the two folders of the move. Radarr/Sonarr never moves files in this workflow
(`moveFiles=false`), so it has no work of its own running at any of these points.

| Stop point | Files | Radarr/Sonarr | Known? |
| --- | --- | --- | --- |
| Before copying | All in old | Old path | Not recorded |
| Copy broke off | Old complete, new partial | Old path | Not recorded |
| Copy done, old folder not or partly deleted | New complete | Old path | Not recorded |
| Old folder gone, new folder not as expected | Changed by something else | Old path | Known to be wrong, not how |
| Files in place, path update failed or unanswered | New complete at the last check | Old, new or another path, or the title is gone | Only if the reason came after the check of the contents |
| Everything checked, only the record is missing (`files_verified`) | New complete | New path, read back | **Known** |
| Title changed or removed in Classifarr | Any of the above | Old or new | Not recorded |

Except in the `files_verified` row, the journal does not say where the files are. So giving up looks once, without
changing anything, and saves what it saw.

## What giving up means

Classifarr closes the journal row and stops checking. It moves, copies and deletes nothing, changes nothing in
Radarr/Sonarr, and leaves History, the corrections and the batch item as they are. The title, its Radarr/Sonarr item
and both folders are free again. It is not a rollback, and it does not say where the title is. The operator records
that afterwards with the existing correction or with a new move.

A move can be given up once a check of it has failed, also while Classifarr still repeats that check by itself.
Before that the move is simply running or waiting for its first check, and the server answers `move_busy`.

## How it is stored

`state = 'completed'`, `completed_at` set, `reason_code = 'move_given_up'`. The plan gets `givenUp` with a version, the
actor, the time, the state and reason before, the number of attempts and what was seen. The saved authorization to
record a correction is removed from the plan.

Every statement that reserves or blocks already tests `state <> 'completed'`, so it releases the title unchanged. The
price is that every reader of `completed` has to tell the two apart. `isGivenUpMove` and `givenUpMoveSql` do that in
one place each:

- `complete` throws `move_given_up` instead of returning as if the move had worked.
- A repeated request for the same library never answers "moved" from a given-up row.
- A batch item that points to a given-up move fails with a text that says to skip it. It is never marked as done.
- The read model for History and batches gives `given_up` as the state. It exposes nothing else of the plan.
- A Discord correction or confirmation of a title that is not marked as sent only records the library, as after a
  stopped move, because the files may be in either folder. A later move of the title that finishes ends this.
- The 30-day removal keeps a given-up row while its title is in History and no later move of it exists.

## What was seen

`observeMove` never throws and never writes. It looks at both folders and asks Radarr/Sonarr at the same time.

| Value | Folder | Value | Radarr/Sonarr |
| --- | --- | --- | --- |
| `present` | Something exists there | `old_folder`, `new_folder`, `other_folder` | The path of the title |
| `absent` | Nothing exists there | `not_found` | The title is gone, or another one has its place |
| `unknown` | Any other error, or no answer in 5 seconds | `unknown` | No connection, an error, an unusable answer, or none in 10 seconds |

No folder is opened and nothing is hashed. The screen says that Classifarr did not check whether the files are
complete.

## Races

| Case | Result |
| --- | --- |
| Give up while any move is copied or checked | The move lock is held: `move_busy`, nothing changes |
| Give up twice | The second answer is the first saved record with `replayed: true`. Nothing is looked at again |
| The move finishes before the confirmation | `move_already_completed` |
| "Check again" arrives after the move was given up | `given_up`. The check names its move inside the lock, so it cannot start a new one |
| A check loses its database session, and with it the lock, and the move is given up meanwhile | Its result is not recorded. A path update that it had sent to Radarr/Sonarr cannot be taken back, so what was seen may be out of date |
| The process ends before the commit, or before the answer | Nothing changed, or the repeat returns the saved record |
| Radarr/Sonarr, a library, the History row or a network folder is gone or hangs | Giving up still works; what cannot be seen is `unknown` |
| A new move after giving up | Works while the files are in the old folder. It is refused before anything happens when the new folder still holds a partial copy, or when Radarr/Sonarr already points to the new folder |

## The list in Command Center

"Unfinished moves" shows up to 50 moves, first those that nobody checks any more, with the reason in plain words.
"Check again" does what a repeated request for the same library does. The question before giving up starts at "Keep
the move". The question and the result name both folders. **These are the paths as Radarr/Sonarr knows them, shown to
administrators only and never logged.** Until now the paths of a move were shown nowhere, but nobody can look for files
without them.

The panel appears with the first unfinished move and stays until the page is left, so that the keyboard has a place
to continue when the last one is gone.

## Shows without a saved TVDB ID

1. A saved TVDB ID is used as before, and TMDB is not asked.
2. Without one, Classifarr asks TMDB for the external IDs of the show. The answer counts only with a positive TVDB ID
   and the TMDB ID of the title.
3. Sonarr must have a series with this TVDB ID **and** report the same TMDB ID for it. Older versions of Sonarr do not
   report one. Then the move is refused with `move_identity_unconfirmed`, because a wrong entry at TMDB could move the
   folder of another show.
4. The ID and its origin are saved with the move, so a later check never asks TMDB again.

A TMDB ID is still never used as a TVDB ID. Both refusals happen before anything is reserved, so "Record it without
moving" is offered. The ID is not written to History: that would change the revision that the move is checked against.

## Research

Read on 2026-12-27.

| Source | What it says | What follows |
| --- | --- | --- |
| [Microsoft, Compensating Transaction pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/compensating-transaction) | "you can't always roll back the data because other concurrent application instances might change the data"; "Sometimes manual intervention is the only way to recover from a failed step" | No automatic copy back. A person ends the move, with the reason and the folders in view. The pattern does not describe "stop and record that the result is unknown" |
| [Microsoft, Saga pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/saga) | After the point of no return "all subsequent actions must be completed" | Deleting the old folder is that point. The action is named "give up", never "undo" or "cancel" |
| [AWS Builders' Library, Making retries safe with idempotent APIs](https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/) | "deliver a semantically equivalent response in every case" | A repeat returns the first record. Without an answer the screen says that it does not know |
| [Radarr, MovieController.cs](https://github.com/Radarr/Radarr/blob/develop/src/Radarr.Api.V3/Movies/MovieController.cs) and [Sonarr, SeriesController.cs](https://github.com/Sonarr/Sonarr/blob/v5-develop/src/Sonarr.Api.V3/Series/SeriesController.cs) | `moveFiles` queues a command. The series list can be filtered by TVDB ID, not by TMDB ID | Keep `moveFiles=false`. TMDB supplies the ID and Sonarr confirms it, instead of reading every series |
| [Sonarr, SeriesResource.cs](https://github.com/Sonarr/Sonarr/blob/v5-develop/src/Sonarr.Api.V3/Series/SeriesResource.cs) | A series has a `TmdbId`. It is absent in 4.0.0.741 and present in 4.0.8.1874 | The comparison above. Not verified: the exact first version, and whether a series that was added earlier has the value before Sonarr refreshes it |
| [TMDB, TV series external IDs](https://developer.themoviedb.org/reference/tv-series-external-ids) | `id` and `tvdb_id` are integers, default 0 | 0 counts as missing |
| [Nielsen Norman Group, Confirmation dialogs](https://www.nngroup.com/articles/confirmation-dialog/) | "Be specific and inform users about the consequence of their action" | The question says what happens and what does not. Nothing has to be typed, because nothing is deleted |
| [W3C APG, Modal dialog](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/) and [Alert dialog](https://www.w3.org/WAI/ARIA/apg/patterns/alertdialog/) | For a step that is hard to reverse, "it may be advisable to set focus on the least destructive action" | The focus starts at "Keep the move", and Escape keeps the move |
| [W3C, WCAG 2.2 Reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html) | No scrolling in two directions at 320 CSS pixels | Rows and paths wrap |

## Left out on purpose

- No rollback, no bulk give-up, no message to Discord, no move between two Radarr or two Sonarr instances.
- Placement from library contents still asks about a show without a saved TVDB ID.
- A warning in the error log about a move is not closed when the move is given up.
- Tests use simulated Radarr, Sonarr and TMDB answers. That a real Sonarr returns the TMDB ID in the answer to a lookup
  by TVDB ID was read in its source, not tried.
