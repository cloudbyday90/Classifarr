# Background work that repeats without a result

Date: 2026-12-30. Three pieces of background work repeated without ever changing
anything. This records why, what replaced them, and what was measured.

## What was found

Measured read-only on one installation with about 8,400 titles and 8,600 history
rows.

| Work | How often | Cost | Result |
| --- | --- | --- | --- |
| Filling graph columns of old history rows | Every start | 8,511 single-row updates, 24 seconds | 0 rows changed |
| Search for titles that need a refresh | Every five minutes | Up to 4,964 titles, 13 MB of details, 0.8 seconds of database time, and up to 0.2 seconds in which the application could do nothing else | 0 titles due |
| TMDB request for the same 16 titles | Every six hours | 64 tasks a day, more than a quarter of all metadata tasks | Company list missing each time |

## Graph columns at startup

The first pass selected every history row with one empty column and wrote it
again. A row whose saved details have no cast or studio stays empty, so it was
selected at every start. Titles that were only read from a library never have
these details: 92 of the 8,600 rows had them.

The second pass ran only with `TMDB_API_KEY` or `TMDB_READ_ACCESS_TOKEN` in the
environment. It read the first 500 rows without a director, skipped those
without a media type in their details, and read the same 500 again. With 500
such rows it never ended. It also sent the key as a bearer token, which an
ordinary TMDB key is not.

Both passes, their startup call and their command-line script are removed. The
columns, their indexes, graph retrieval and the fill rates stay. Every writer of
history rows fills the columns when it saves a row, and nothing changes the
cast, company or genre details of a row later.

An installation that updates directly from v0.43.7-beta or older keeps older
rows without these details. Graph retrieval, off by default, and the fill rates
read them without a fallback. The policy comparison falls back to the saved
details.

## Search for titles that need a refresh

The statement checked the last attempt, the retry time and the lease, but not
whether the saved record is still valid for 30 days. That check ran in JS after
every title had been loaded.

[Automatic inventory observation repair](inventory-observation-repair-design.md)
decided that SQL must not certify provider JSON, because an earlier SQL check hid
damaged records from the repair. That still holds:

- `INVENTORY_TMDB_CURRENT_SQL` recognizes only the shape of a current record:
  dates, version, identity, and the types of its fields. Anything unclear counts
  as not current and is read. A damaged date cannot fail the statement, because
  dates are compared as text after a format check.
- `inventoryTmdbObservationDue` keeps the decision about every title that is read.
- Damage inside a record, such as an unusable keyword, is invisible to SQL.
  `QueueRefillService` therefore reads every record in a full round after each
  start, when an update may have changed what is valid, and then every six hours,
  the time between two attempts for one title. A repair that failed is tried
  again after at most twelve hours instead of six.
- The page after a library sync uses the same check.

| Option | Pros | Cons | Decision |
| --- | --- | --- | --- |
| Shape check in SQL, full rounds every six hours | Nothing is loaded in most runs; repair stays automatic | Two kinds of rounds | Implement |
| Load only the TMDB record of each title | No second check | Still loads every title; database time fell only from 894 to 755 ms | Reject |
| Fetch date column alone | Fastest | Hides records without a company list | Reject |
| Shape check without full rounds | One kind of round | Damage inside a record waits up to 30 days | Reject |

## Titles that TMDB was asked about for ever

All 16 titles had the same cause: TMDB lists one company twice under two numbers.
The adapter treated this as a contradiction and dropped the whole list. The
record was then saved without the field, which also means "saved by a version
that did not keep companies", so the title was due again after six hours.

- Within one answer, the company is kept once with the lower number, the older
  entry. On the measured installation 133 titles use the lower numbers of these
  pairs and 23 the higher ones. Requests get the same rule, so both sides of a
  comparison agree.
- Two sources that name different numbers still make the company set neutral.
- When TMDB answered and the list is unusable for another reason, the field is
  saved as `null`. That counts as an answer until the ordinary refresh after 30
  days. A missing field is still asked for once.

## Verification

- A table of record shapes compares the SQL check with the JS check, including
  damaged dates, other identities and records from the future.
- All 26 damaged kinds of the existing validity table are found after a start and
  again six hours later.
- 5,200 current titles load nothing, and one title that is due among them is found.
- The plan tests for one read per table also run with the new check.
- A title with an unusable company list is requested once.
