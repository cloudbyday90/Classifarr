# Library size limits

Date: 2026-12-29. Status: implemented.

## Problem

Several older background parts read every description vector of the libraries into memory and refused to work above
a fixed size. Nothing told an operator so in plain words.

- Two scheduled tasks, `inventory-representative-profile-refresh` and `inventory-multi-scale-context`, refused more
  than 8,000,000 vector values. That is 7,812 descriptions with 1,024 dimensions. Above it they failed on every run
  and wrote an error each time.
- The learned library fit, which compares the genres, studios, companies and ratings of the libraries, silently left
  scoring above 10,000 descriptions of one media type.
- The policy comparison under Evaluation progress would have failed every hour above 10,000 descriptions.

## What changed

**Two tasks removed.** Neither changed where a title goes. The first compared two scoring methods for a card in the
Command Center. The second added up to three examples per candidate to the prompt of a local AI. Two comparisons of
the prompt with and without such examples showed no benefit. One of them was only a partial run, and neither proves
that the examples were harmful. The deciding facts were the missing benefit, the cost, and that the tasks did not
work any more at common library sizes. A larger limit would have needed 0.5 to 1 GB of memory at 50,000 to 100,000
descriptions.

The modules stay in the repository, because developer study scripts use them. Their table and stored profiles stay
too, so there is no migration and an older version finds its data.

**The learned library fit works up to the supported size.** The limits are those of placement from library contents:
50,000 titles of one media type, 64 libraries and 250,000 different facts. `INVENTORY_PROFILE_TITLE_LIMIT` and
`INVENTORY_PROFILE_LIBRARY_LIMIT` in `inventoryLearnedProfiles.mjs` state them once.

- The fit is written as a generator that pauses after every 2,000 titles. `utils/pausingWork.mjs` runs it either at
  once or with a turn for other work at each pause. The result is the same.
- All readers share one cache of 32 MB. At 50,000 titles a model weighs about 8 MB, so the former 4 MB per reader
  would have meant a new fit for every request.
- One fit runs at a time. Requests that arrive together would otherwise each need the memory of a whole library. One
  that needs the same model finds it in the cache when its turn comes. A cancelled request leaves a fit that is under
  way for the others.
- Too many different facts are remembered like a model, so that the next request does not count them again.
- The title limit counts every title of the media type, also one that is held out. Otherwise the answer at the limit
  would depend on the requested title, and the notice would open and close all the time.

Measured on a developer machine with generated data, eight libraries and one media type:

| Titles | First request | Next request | Longest time without a turn for other work |
|---|---|---|---|
| 10,000 | 0.3 s | 0.2 s | 0.03 s |
| 25,000 | 0.9 s | 0.6 s | 0.05 s |
| 50,000 | 1.7 s | 1.1 s | 0.10 s |

**A size limit is reported once.** `sizeLimitNotice.mjs` lists every part that stops at a size, with the limit, the
effect and what still works.

- The first time a limit is met, one warning is written. An entry that is already open is not repeated, also not
  after a restart. It closes when a run stays within the limit, or when the part is switched off or has nothing to
  read any more.
- A scheduled task above its limit does not fail. It reports `paused`, rests for a day and then looks again. A
  restart also makes it look again. Housekeeping of the same task, such as deleting expired vectors, then runs once a
  day too.
- Older failures are closed only where they named the limit as their cause. Only the policy comparison did that. The
  others stay open until the task works again or an operator resolves them.
- Timeouts and other failures behave as before, because they can heal by themselves.

**Old entries close.** At every start, `closeRetiredTaskEntries` closes what the two removed tasks left open. After
the first start it finds nothing.

## Where the limits are now

| Part | Limit | Above it |
|---|---|---|
| Learned library fit, placement from library contents | 50,000 titles of one media type, 64 libraries, 250,000 different facts | One entry in the logs; scoring works without the fit |
| Similar-title data | 100,000 descriptions or 120,000 rows | One entry in the logs; no similar titles |
| Policy comparison | 10,000 descriptions, or 20,000,000 vector values | One entry in the logs; the comparison is paused |
| Evidence coverage of a library | 10,000 titles in the library | The page says so |

## Known gap

The query that ranks similar titles has a time limit of 5 seconds and compares every title of the candidate
libraries. A read-only estimate took 3.3 s for 50,000 titles and 7.1 s for 100,000 on a developer machine. Above
some size in between, and earlier on slower servers, similar titles are missing without a notice. This work did
not change that.
