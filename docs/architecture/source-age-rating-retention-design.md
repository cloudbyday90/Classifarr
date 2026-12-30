# Age ratings of titles without a rating at the source

Status: implemented.

## Problem

`content_rating` holds the age rating that Classifarr uses. `original_rating`
holds the source's own rating when Classifarr replaced it by the one from OMDb
or TMDB.

The library sync kept a replaced rating only when `original_rating` was set.
When the media server gives no rating for a title, there is nothing to put
there. So this happened again and again:

1. The rating correction stored the OMDb rating.
2. The next library sync wrote the source's empty value over it.
3. The correction ran at the next start or at 3 a.m. and stored it again.

In a test library of 8,419 titles, ten titles were affected, seven of them
corrected 15 times in a week. The number depends on the media server: a source
without rating data affects every title that has only a provider rating.

Between the sync and the correction, placement from library contents compared
requests with these titles as if they had no rating. The sync also determined
their content categories without it. Each change marked the library's profile
as outdated. The profile's own figures were right, because they fall back on
the provider rating.

## Decision

When the source gives no rating, the sync stores the provider rating that is
already in the title's metadata: OMDb first, then TMDB. It uses the same
function as the correction, so the two cannot disagree. The content categories
are determined with the same rating. The upsert statement is unchanged, and
there is no additional query.

| Source | Provider rating known | Stored rating |
| --- | --- | --- |
| Gives a rating | either | As before |
| Gives none | yes | The provider rating |
| Gives none, gave one before | yes | The provider rating |
| Gives none, gave one before | no | None, as before |
| Another title under the same key | belonged to the old title | None |

The last row needs no special handling. The sync drops the metadata of the old
title before the rating is chosen.

A provider value that is not text is ignored. Damaged metadata must not stop a
library sync.

## Alternatives

- **Keep any stored rating when the source gives none.** A rating that the
  source removed on purpose would stay for ever.
- **Run the correction after each sync.** The rating would still be missing for
  a while, and each round would write the title twice.

## Verification

Database tests run the sync twice for each case in the table. They check that
the profile revision does not change and that the correction finds nothing to
do.
