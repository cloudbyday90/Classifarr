# Classification API

Classify media items using Classifarr's Policy Engine, view classification history, and manage the classification queue.

---

## Table of Contents

1. [Overview](#overview)
2. [Classification Endpoints](#classification-endpoints)
3. [Placement Confirmation](#placement-confirmation)
4. [Content Categories](#content-categories)
5. [Queue Management](#queue-management)
6. [Classification History](#classification-history)
7. [Policy-Based Classification](#policy-based-classification)
8. [Examples](#examples)

---

## Overview

The Classification API provides:

- **Manual classification** of media by TMDB ID
- **Classification history** tracking
- **Queue management** for batch processing
- **Policy-based routing** with confidence thresholds
- **Reclassification** of existing items

### Authentication

All endpoints require authentication via JWT token or API key.

**Write operations** require `read_write` permission.

---

## Classification Endpoints

### POST /api/classification/classify

Manually classify a media item by TMDB ID.

**Authentication:** Required (API Key or JWT)

**Request Body:**
```json
{
  "tmdb_id": 862,
  "media_type": "movie",
  "title": "Toy Story"
}
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `tmdb_id` | integer | Yes | TMDB ID of the media |
| `media_type` | string | Yes | `movie` or `tv` |
| `title` | string | No | Media title (optional, for display) |

Unsupported media types are rejected with HTTP 400 before enrichment or
classification. A title or genre containing “music” does not exclude an item
whose declared type is `movie` or `tv`.

**Success Response (200):**
```json
{
  "success": true,
  "library_id": 1,
  "library_name": "Kids Movies",
  "confidence": 92,
  "method": "policy",
  "signals": {
    "preset_score": 85,
    "pattern_score": 90,
    "rag_score": 95,
    "history_score": 88
  },
  "processing_time": 0.45
}
```

**Example:**
```bash
curl -X POST http://localhost:21324/api/classification/classify \
  -H "X-API-Key: clf_your_key" \
  -H "Content-Type: application/json" \
  -d '{
    "tmdb_id": 862,
    "media_type": "movie",
    "title": "Toy Story"
  }'
```

---

### Pending classification answers

`GET /api/classification/pending` returns pending items and their current
`policy_question_answer` contracts where available. `items[].id` and the
contract's `candidate_item.classification_id` use JSON integers through
`9007199254740991` and exact decimal strings above that value.

A saved question with an invalid policy or library context reference remains
in the list with `policy_question_stale: true`, reason
`policy_context_invalid`, and no current context version. Retry the item to
refresh its review before answering. Its answer contract is `null`. Other
pending items remain available. Native questions also require the separately
saved destination ID and the resolve option's library ID to agree.

A failed context lookup keeps its rows visible with stale reason
`policy_context_unavailable` and a `null` answer contract. Refresh the
pending list to check those items again. A failed primary read returns `503`
with `pending_reviews_unavailable`, or `DATABASE_STATEMENT_TIMEOUT` with
`Retry-After` for a statement timeout. A successful empty list returns `200`
with `count: 0` and `items: []`.

`items[].waiting_since` is the time the title began to wait, in ISO 8601 UTC. It
stays the same when the title is checked again automatically, retried or replaced
by a newer record. A title that was answered or placed and is requested again
starts a new wait. `created_at` belongs to the current record only. When no link
to an earlier record is stored, both describe the current record.

`items[].policy_question_reason` says why Classifarr is asking. It is `null` when
the question cannot be answered. It is not part of the answer contract, so it can
become more precise after the title was compared with your libraries without
making a displayed question stale.

| Field | Meaning |
|-------|---------|
| `version` | `placement_question_reason.v1` |
| `reason` | The first of these that applies: `destination_unavailable`, `source_failed`, `hard_limit_unreadable`, `library_paused`, `confirmation_required`, `declared_vs_observed`, `sources_disagree`, `new_library`, `not_separable`, `close_candidates`, `not_strong_enough`, `too_little_evidence`, `automatic_placement_off` |
| `source` | `library_contents`, or `current_scoring` while there is no readable comparison with your libraries |
| `score_state` | `scored`, `waiting` (the comparison is still expected) or `none` |
| `headline`, `detail` | The sentence the app shows, and what it adds to it or `null` |
| `candidates[]` | The libraries of the question in the same order: `library_id`, `library_name`, `share` (of 100, or `null`), `not_compared` (why the library was left out, or `null`), and `supports` (at most 3) and `against` (at most 2) as `{ code, text }` |
| `separating` | What tells the libraries apart, or `null` |
| `missing`, `failed` | Names of what the title or the libraries gave nothing for, and of what did not answer |
| `disagreement` | A sentence when the two scorings suggest different libraries, or `null` |
| `try_again_first` | `true` when a retry is the better first step |

`source_failed` is also given for every title that was held because Classifarr
could not check whether automatic placement into the chosen library is paused
(routing value `placement_pause_unknown`) or what the threshold for automatic
placement is (`automatic_threshold_unknown`), whatever the scores say. `failed` is
then empty and `detail` says what could not be checked. A source that failed as well, or a
limit that could not be read, is given first.

For a library whose operator turned on placement from its contents, the reason
says why that did not place the title. `sources_disagree` means that the current scoring and what
your libraries hold point to different libraries; `candidates[]` then includes
both. `declared_vs_observed` is also given when your own rule avoids the title.
`source_failed` is also given when the contents could not be compared in time.

The list response also includes `automatic_rerun`. It reports the daily
re-run of decisions that have waited longer than `threshold_days`:

```json
{
  "automatic_rerun": {
    "threshold_days": 7,
    "last_run": {
      "last_run_at": "2026-12-19T03:00:00.000Z",
      "outcome_id": "completed",
      "selected": 4,
      "queued": 3,
      "skipped": 1,
      "failed": 0
    }
  }
}
```

`last_run` is `null` before the first run. `outcome_id` is one of
`completed`, `no_candidates`, `partial_failure` or `failed`. If the saved
result cannot be read, `automatic_rerun` is `null` and the list still loads.

The list response also includes `rerun_result_check`. It reports the daily
check that matches finished re-runs to the records they saved:

```json
{
  "rerun_result_check": {
    "last_run": {
      "last_run_at": "2026-12-19T03:15:00.000Z",
      "outcome_id": "completed",
      "selected": 12,
      "linked": 9,
      "no_record": 0,
      "not_linked": 3,
      "reopened": 0,
      "deferred": 0
    }
  }
}
```

`last_run` is `null` before the first run. `outcome_id` is one of
`completed`, `no_candidates`, `more_remaining`, `partial_failure` or
`failed`. `deferred` counts records that were busy and are checked again on
the next run. If the saved result cannot be read or is not valid,
`rerun_result_check` is `null` and the list still loads. Clients show
nothing in that case; `last_run: null` alone means no check has run yet.

`GET /api/classification/pending/count` returns the number of items in the
list above. It counts decisions waiting for an answer and scheduled retries,
with no age limit.

`POST /api/classification/pending/:id/resolve` accepts a canonical positive
decimal History ID up to `9223372036854775807`. Send the current contract's
version and fingerprint, the action ID, and the required destination ID.
Send `destination_library_id` as a positive JSON integer or canonical decimal
string from `1` through `2147483647`. Invalid values return `400`.
An invalid saved question context follows the existing stale-question `409`.
The response's `classificationId` uses the same number-or-string convention.
The server returns the existing completed result on an exact receipt replay
without routing a second time. Larger IDs require a matching saved row binding.
[Admission design](../architecture/pending-web-bigint-admission-design.md)

### Retired legacy clarification submissions

`POST /api/clarifications/:id/respond` returns `410 Gone` after authentication,
with `code: "clarification_response_retired"` in the JSON error body. Stop
submitting to this endpoint. Operators can review current decisions in the
Classifarr Command Center. API clients can fetch the current pending-answer
contract and use the pending resolution endpoint above with its own payload.
Historical responses stay recorded.

### Retired prompt endpoints

`GET /api/prompts/pending` and `GET /api/prompts/batch` return `410 Gone`
with `code: "prompt_queue_retired"`. `POST /api/prompts/:id/respond` still
requires an administrator session, then returns `410 Gone` with
`code: "prompt_response_retired"`. These responses send
`Cache-Control: no-store`. Use the pending list and pending resolution
endpoints above instead.

`GET /api/prompts/:id` remains available for reading a recorded prompt. It
requires authentication and accepts canonical positive decimal History IDs
up to `9223372036854775807`. Keep larger IDs as strings in JavaScript. The
response's `data.id` is a number through `9007199254740991` and a string above
that boundary.

---

### GET /api/classification/history

Get classification history with filtering and pagination.

**Authentication:** Administrator session or administrator bearer JWT.

Each item can include a `history_events` timeline in chronological order.
The top-level `id` and each `history_events[].id` are JSON numbers within
JavaScript's safe integer range. Larger IDs are exact decimal strings.
`is_final` identifies the event represented by the top-level item.
The `replacement_classification_id` and `replacement_task_id` fields in
`metadata.classification_details.outcome_link` and `history_events[].outcome`
use exact decimal strings for valid legacy numeric IDs above the safe range.
These values represent the stored references.

Each item also includes `status_summary`, a fixed projection of the record's
current state:

| Field | Description |
|-------|-------------|
| `state_id` | One of `completed`, `routed`, `verified`, `corrected`, `needs_decision`, `retry_scheduled`, `rerun_requested`, `rerun_no_result`, `rerun_not_linked`, `replaced`, `reclassified`, `failed` or `unknown` |
| `final` | `true` only for `completed`, `routed`, `verified` and `corrected` |
| `retry_task_id` | The related task for `rerun_requested`, or for a `failed` record whose retry task ended; otherwise `null` |
| `replacement_classification_id` | The newer History record for `replaced`, when known; otherwise `null` |

Both IDs use the same number-or-string convention as `id`. The summary never
contains free text; clients choose their own labels.

`rerun_no_result` marks a re-run whose task finished without saving a new
record. `rerun_not_linked` marks a re-run that ended, but whose result could
not be matched to a record. Both have `final: false` and `null` IDs. The
record's `pending_reason` explains the outcome. When a re-run task completes,
ends or is removed, the server links the source record to the record the task
saved in `outcome_link.replacement_classification_id`, so the record reads
`replaced`. That ID is written once and never overwritten.

`metadata.retry_task_resolution` is the audit note of that conclusion:

```json
{
  "version": "classification.retry_task_resolution.v1",
  "task_id": "1520",
  "outcome": "linked",
  "task_state": "completed",
  "evidence": "task_result",
  "replacement_classification_id": 8841,
  "reason_code": null,
  "resolved_by": "task_completion",
  "resolved_at": "2026-12-19T03:15:00.000Z"
}
```

- `outcome`: `linked`, `no_record` or `not_linked`.
- `task_state`: `completed`, `failed`, `cancelled` or `removed`.
- `evidence`: `task_result`, `task_routing`, `intake_receipt` or `null`.
- `reason_code`: `null`, `task_completed_without_result`,
  `task_result_unavailable` or `replacement_check_failed`.
- `resolved_by`: `task_completion`, `manual_classification`, `task_end`,
  `queue_removal` or `scheduled_check`.
- `previous`: present only when a later `linked` note replaced an earlier note
  for the same task.

`task_id` is always a decimal string. `replacement_classification_id` follows
the number-or-string convention. A new retry removes the note.

`retry_recovery` is `null` unless an operator can retry a failed record. Then
it is `{ "eligible": true, "reasonCode": ... }`, where `reasonCode` is
`retry_task_ended`, `retry_exhausted` or `legacy_pending_unresolved`. The last code marks a record that an earlier
version left waiting without a saved result. Only an operator can retry it;
automatic recovery skips it.

**Query Parameters:**

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `page` | integer | `1` | Page number |
| `limit` | integer | `50` | Items per page (max 200) |
| `media_type` | string | - | Filter by `movie` or `tv` |
| `library_id` | integer | - | Filter by library |
| `method` | string | - | Filter by classification method |
| `excludeMethod` | string | - | Exclude specific method (e.g., `source_library`) |

**Success Response (200):**
```json
{
  "data": [
    {
      "id": "9007199254740993",
      "title": "Toy Story",
      "media_type": "movie",
      "tmdb_id": 862,
      "library_id": 1,
      "library_name": "Kids Movies",
      "confidence": 92,
      "method": "policy_engine",
      "created_at": "2026-02-01T12:00:00Z",
      "history_event_count": 2,
      "history_events": [
        { "id": 1, "method": "policy_recheck", "is_final": false },
        { "id": "9007199254740993", "method": "policy_engine", "is_final": true }
      ],
      "metadata": {
        "signals": {
          "preset_score": 85,
          "pattern_score": 90
        }
      }
    }
  ],
  "pagination": {
    "page": 1,
    "limit": 50,
    "total": 247,
    "totalPages": 5
  }
}
```

**Example methods:**
- `policy_engine` - Classified by policy engine
- `manual_classification` - Manually classified by user
- `source_library` - Already in library (authoritative)
- `exact_match` - You already placed this title; the same library is used again
- `library_contents` - Placed because the title clearly resembles what the library holds
- `only_possible_library` - No other library could take the title
- `library_tie_rule` - Placed by your rule for libraries with the same contents
- `manual_correction` - User correction
- `ai_analysis` - AI-based classification

`GET /api/classification/history-methods` returns the complete list.

**Titles you already placed:** when a title you confirmed or corrected is
requested again, Classifarr uses the library from your newest decision and sends
the title there. It is classified normally instead when that library is inactive
or deleted. With `require_all_confirmations` on, the result waits as a pending
decision for you to confirm.

`metadata.classification_details.routing` records what happened to the request.
Some of its values:

| Value | Meaning |
|-------|---------|
| `already_in_library` | The title is already in a library (`existing_media` or `source_library`), so nothing was sent. Earlier versions recorded `threshold_not_met` |
| `threshold_not_met` | Classifarr has a suggestion, but not a score of the policy that could place the title without asking. Nothing was sent and the title waits for an answer |
| `remembered_placement_unverified` | The result names a remembered library, but the server could not verify that the result came from your saved decision. Nothing was sent and the title waits for review |
| `contents_placement_unverified` | The result says that library contents placed the title, but the server could not verify that this decision made it. Nothing was sent and the title waits for an answer |
| `library_paused` | Automatic placement into the chosen library is paused after corrections. Nothing was sent and the title waits for an answer |
| `hard_limit_unreadable` | A library was skipped because one of its limits could not be checked for this title. Nothing was sent and the title waits for an answer |
| `placement_pause_unknown` | Classifarr could not check whether the chosen library is paused. Nothing was sent and the title waits for an answer |
| `low_confidence` | The policy of the library accepts the title, but its confidence is below 70, below which nothing is placed without asking. Nothing was sent and the title waits for an answer |
| `below_automatic_threshold` | The confidence is below the policy's own threshold or the Auto-Classify Threshold in Settings. This applies to every request, with and without an AI provider. Nothing was sent and the title waits for an answer |
| `automatic_threshold_unknown` | One of these two thresholds is missing, is not a valid percentage, or could not be read. Nothing was sent and the title waits for an answer |

`metadata.classification_details.contents_decision` is there when a library of
the title's kind had placement from its contents turned on. It says what that
changed: `action` (`keep_policy`, `place_from_contents` or `ask`), `basis` (what
the decision rests on), `reason` and `detail` of a question, `share` and
`neededShare` of the leading library, `unavailable` (why nothing was compared),
and the IDs of the libraries. It holds no titles or library names.

`move_recovery` is the unfinished move of the title to another library, or else the last
one that is still in the journal, or `null`: `operationId`, `state`, `reasonCode`, `nextAttemptAt`, `updatedAt`,
`completedAt` and `givenUp`. The state is `moving`, `files_verified`, `needs_attention`,
`completed` or `given_up`. `given_up` means that an administrator ended the move and
that Classifarr did not finish it. `givenUp` then holds `stateBefore` and `observed`, as
described under [giving up a move](#post-apiclassificationmovesidgive-up). It is `null`
otherwise.

**Example:**
```bash
# Get recent classifications (exclude source_library for "new" classifications)
curl -X GET "http://localhost:21324/api/classification/history?limit=20&excludeMethod=source_library" \
  -H "Authorization: Bearer YOUR_JWT_TOKEN"

# Get movie classifications for a specific library
curl -X GET "http://localhost:21324/api/classification/history?media_type=movie&library_id=1" \
  -H "Authorization: Bearer YOUR_JWT_TOKEN"
```

---

### GET /api/classification/history-methods

List the classification methods for the `method` filter, with display labels.

**Authentication:** Administrator session or administrator bearer JWT.

Methods that only earlier versions saved are listed while History still has
records that use them.

**Success Response (200):**
```json
{
  "methods": [
    { "value": "policy_auto", "label": "Policy Auto" },
    { "value": "exact_match", "label": "Exact Match" }
  ]
}
```

---

### GET /api/classification/history/:id

Get detailed information about a specific classification.

**Authentication:** Administrator session or administrator bearer JWT.

Use a positive canonical decimal History ID up to `9223372036854775807`.
Malformed or out-of-range IDs return `400`. A missing classification returns
`404`. After authorization, the handler sends `Cache-Control: no-store`.
In the detail JSON, safe History IDs are numbers and larger History IDs are
exact decimal strings.
The detail metadata uses the same replacement reference representation as
the list. The detail also includes the list's `status_summary` and
`retry_recovery` fields.

**Success Response (200):**
```json
{
  "id": 1,
  "title": "Toy Story",
  "media_type": "movie",
  "tmdb_id": 862,
  "library_id": 1,
  "library_name": "Kids Movies",
  "confidence": 92,
  "method": "policy",
  "created_at": "2026-02-01T12:00:00Z",
  "metadata": {
    "signals": {
      "preset_score": 85,
      "pattern_score": 90,
      "rag_score": 95,
      "history_score": 88
    },
    "matched_presets": ["family_friendly", "animation"],
    "processing_time": 0.45
  }
}
```

**Example:**
```bash
curl -X GET http://localhost:21324/api/classification/history/1 \
  -H "Authorization: Bearer YOUR_JWT_TOKEN"
```

### GET /api/classification/history/:id/profile

Read the stored library profile snapshot for the selected classification.
This endpoint uses the same administrator check, ID syntax, and cache policy
as the detail read. It returns the saved snapshot with `200`, or `404` if
the classification or snapshot is missing.

---

### GET /api/classification/automatic-placements

List the titles that Classifarr placed without asking in the last 90 days, newest first.
Placements whose first library was deleted are left out.

**Authentication:** Administrator session or administrator bearer JWT.

**Query Parameters:** `state` (`unreviewed`, `right`, `corrected` or `aged`), `limit` (1–100,
default 50) and `before` (the `next` value of the previous page). Invalid values return `400`.

**Success Response (200):**
```json
{
  "version": "automatic_placements.v1",
  "review_days": 14,
  "counts": { "unreviewed": 1, "right": 0, "corrected": 0, "aged": 0 },
  "items": [
    {
      "classification_id": "12",
      "title": "Example",
      "year": 2020,
      "media_type": "movie",
      "placed_at": "2026-12-25T12:00:00.000Z",
      "library": { "id": 1, "name": "Movies" },
      "state": "unreviewed",
      "days_left": 12,
      "corrected_to": null,
      "move": "none",
      "score": 91.5,
      "contents": { "share": 71.2, "runner_up": { "library_id": 2, "library_name": "Family", "share": 20 } },
      "unreadable_limit": []
    }
  ],
  "next": null
}
```

- `library` is where the title was first placed. IDs of classifications are always strings.
- `days_left` is set only for `unreviewed`.
- `move` is `none`, `in_progress`, `needs_attention` or `stopped`. A move stops for good when the title
  changed after it started. Its files may then be in the old or the new folder.
- `contents` is `null` without a score from library contents.
- `unreadable_limit` lists libraries that were skipped because the title had no value for one of their limits.

### POST /api/classification/automatic-placements/:id/right

Mark an automatic placement as right. Repeating it changes nothing.

**Authentication:** Administrator session or administrator bearer JWT.

**Success Response (200):** `{ "classification_id": "12", "state": "right", "changed": true }`

Returns `404` for an unknown title, and `409` with one of these codes: `not_an_automatic_placement`,
`already_corrected`, or `move_in_progress` while a move of the title is unfinished.

### POST /api/classification/corrections

Record the correct library for a title. Its files are not moved.

**Authentication:** Administrator session or administrator bearer JWT.

**Request Body:**
```json
{
  "classification_id": 1,
  "corrected_library_id": 2
}
```

**Success Response (200):** the saved correction, with `policy_learning` saying whether the library is
remembered for this title.

While a move of the title is unfinished, the answer is `409` with
`{ "error", "code": "move_in_progress", "message", "record_only": false }`. This does not apply to a move
that stopped because the title changed, or that was given up.

**Example:**
```bash
curl -X POST http://localhost:21324/api/classification/corrections \
  -H "Authorization: Bearer YOUR_JWT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "classification_id": 1,
    "corrected_library_id": 2
  }'
```

### POST /api/classification/reclassify

Move a title and its files to another library in Radarr or Sonarr, and record the correction. Both libraries
must use the same instance. A title without files gets its new path only.

**Authentication:** Administrator session or administrator bearer JWT.

**Request Body:**
```json
{
  "classification_id": 1,
  "target_library_id": 2
}
```

The actor is always the signed-in administrator. A `corrected_by` value in the body is ignored.

| Status | Meaning |
|--------|---------|
| `200` | The title was moved, and the library is remembered for it |
| `400` | Invalid IDs, or the title is already in this library |
| `404` | Unknown title |
| `409` | `{ error, code, message, record_only }` with a `code` that starts with `move_`. When `record_only` is `true`, nothing will be moved and the correct library can be recorded with `POST /api/classification/corrections` |
| `503` | `code` is `move_dependency_unavailable`. The move started and is finished in the background. Do not move or delete either folder |

`move_classification_changed` with `record_only: true` means that an earlier move stopped because the title
changed. Check where its files are before you record the library. With `record_only: false`, the title changed
before anything was moved.

For a TV show without a saved TVDB ID, Classifarr asks TMDB for it. `move_identity_missing` means that there is no
usable answer. `move_identity_unconfirmed` means that Sonarr does not report the same TMDB ID for the show.

### GET /api/classification/moves/unfinished

List the moves to another library that did not finish. At most 50, first those that Classifarr no longer checks
by itself. This reads the database only.

**Authentication:** Administrator session or administrator bearer JWT.

**Success Response (200):**
```json
{
  "version": "unfinished_moves.v1",
  "total": 1,
  "items": [
    {
      "id": "00000000-0000-4000-8000-000000000001",
      "state": "needs_attention",
      "reason_code": "move_source_remains",
      "attempts": 3,
      "created_at": "2026-12-27T12:00:00.000Z",
      "updated_at": "2026-12-27T12:05:00.000Z",
      "next_attempt_at": null,
      "classification_id": "12",
      "media_type": "movie",
      "title": "Example",
      "year": 2020,
      "source_library": "Movies",
      "target_library": "Movies 4K",
      "old_folder": "/media/movies/Example (2020)",
      "new_folder": "/media/movies-4k/Example (2020)"
    }
  ]
}
```

- `state` is `moving`, `files_verified` or `needs_attention`. Classifarr checks the first two again by itself, not
  before `next_attempt_at`. In `files_verified`, all files are in the new folder and Radarr or Sonarr points to it.
  Only the record in Classifarr is missing.
- `reason_code` is `null` until a check has failed.
- `title` and `year` are `null` when the title is no longer in History. A library name is `null` when the library
  no longer exists.
- The folders are the paths as Radarr or Sonarr knows them.

### POST /api/classification/moves/:id/check

Check an unfinished move again, and finish it when its files are in place. This takes as long as reading all files
of the title. If the move was planned before the files arrived, they are moved now.

**Authentication:** Administrator session or administrator bearer JWT.

**Success Response (200):** `{ "status": "completed" }`, or `{ "status": "given_up" }` for a move that was given up.

Returns `400` for an invalid ID and `404` for an unknown move. `409` with `{ error, code, message, record_only }` says
why the move cannot be finished, or with `move_busy` that Classifarr is working on a move. `503` with
`move_dependency_unavailable` means that something could not be reached.

### POST /api/classification/moves/:id/give-up

Stop trying to finish a move. Classifarr moves, copies and deletes nothing, and changes nothing in Radarr or Sonarr
or in History. It looks once where the files are and saves what it saw. After that the title can be corrected or
moved again.

**Authentication:** Administrator session or administrator bearer JWT.

**Success Response (200):**
```json
{
  "status": "given_up",
  "replayed": false,
  "given_up": {
    "at": "2026-12-27T12:10:00.000Z",
    "by": "admin",
    "state_before": "needs_attention",
    "reason_before": "move_source_remains",
    "observed": { "oldFolder": "present", "newFolder": "present", "arr": "old_folder" }
  }
}
```

- `oldFolder` and `newFolder` are `present`, `absent` or `unknown`. `present` does not say that the files are complete.
- `arr` is where Radarr or Sonarr has the title: `old_folder`, `new_folder` or `other_folder`. It is `not_found` when
  the title is gone, and `unknown` when there was no usable answer.
- Repeating it returns the first saved record with `replayed: true`.

| Status | Meaning |
|--------|---------|
| `400` | Invalid ID |
| `404` | Unknown move |
| `409` | `move_already_completed`: the move finished in the meantime. `move_busy`: Classifarr is working on a move, or has not checked this one yet. Nothing was given up |

A batch item whose move was given up cannot be finished. Retrying it fails with `move_given_up`. Skip it instead.

---

## Placement Confirmation

These endpoints control the **Ask me before every placement** switch in
**Settings → Classification → Confidence**. The switch is the existing
`require_all_confirmations` setting.

### GET /api/settings/placement-confirmation

Read the switch and how often it held a placement back.

**Authentication:** Administrator session or administrator bearer JWT.

**Success Response (200):**
```json
{
  "enabled": true,
  "held_back_count": 12,
  "held_back_window_days": 30
}
```

`held_back_count` counts History records from the last 30 days that would have
been sent if the switch were off. It excludes records stopped for any other
reason and records replaced by a newer decision for the same title.

### PUT /api/settings/placement-confirmation

Turn the switch on or off. The change applies to the next placement. Decisions
already waiting stay in the pending list.

**Authentication:** Administrator session or administrator bearer JWT.

**Request Body:**
```json
{ "enabled": false }
```

The response has the same fields as the `GET` response. A value other than
`true` or `false` returns `400`.

---

## Content Categories

Classifarr checks each new request, and each title in a library, for nine
categories: `standup`, `concert`, `kdrama`, `anime`, `adultAnimation`,
`halloween`, `holiday`, `realityTV` and `documentary`. A category describes a
title. It never selects a library and never decides whether a title is sent.

Each detected category has a strength. `strong` rests on evidence such as a TMDB
genre or keyword. `supporting` rests on a hint, such as a word in the
description, and is reported only when `include_supporting` is on.

The response of `POST /api/classification/classify` includes:

| Field | Description |
|-------|-------------|
| `contentCategories` | Every detected category as `{ "type", "strength" }`. An empty list means that nothing was found. The field is missing when the check is switched off or failed. |
| `bestMatch` | The first category, or `null`, with its `type`, `strength` and `reasoning`. `confidence` is `90` for `strong` and `60` for `supporting`. It is kept for existing readers and is not a probability. |

History keeps the full result in `metadata.contentAnalysis`. Its `status` is
`detected`, `none` or `error`, and `evidenceAvailable` lists which data the
check could use. An `error` is never reported as `none`.

A library rule preview with a `content_type` condition lists the titles that have
that category stored.

### GET /api/settings/content-categories

**Authentication:** Administrator session or administrator bearer JWT.

**Success Response (200):**
```json
{
  "enabled": true,
  "include_supporting": false,
  "in_ai_prompts": false
}
```

| Field | Description |
|-------|-------------|
| `enabled` | Check new requests. Titles in libraries are checked either way. |
| `include_supporting` | Also report categories that have only supporting evidence. |
| `in_ai_prompts` | Tell the AI which categories were detected. Off unless an administrator turns it on. |

### PUT /api/settings/content-categories

Send one or more of the fields above. Other fields keep their value. Each real
change is listed under **Configuration Change History** in
**Settings → Classification → Confidence** and can be reverted there. A value
other than `true` or `false`, or a request without any of the fields, returns
`400` and changes nothing. The response has the same fields as the `GET`
response.

**Authentication:** Administrator session or administrator bearer JWT.

### GET /api/settings/content-categories/report

What the stored checks found. The report contains counts and library names, and
no titles.

**Authentication:** Administrator session or administrator bearer JWT.

**Success Response (200):**
```json
{
  "libraries": [
    {
      "id": 1,
      "name": "Example library",
      "media_type": "movie",
      "items": 120,
      "evaluated": 118,
      "failed": 2,
      "categories": { "anime": 14, "documentary": 3 }
    }
  ],
  "evidence": {
    "evaluated": 118,
    "genre_ids": 110,
    "keywords": 96,
    "original_language": 110,
    "certificate_band": 80
  },
  "requests": {
    "window_days": 30,
    "evaluated": 40,
    "with_categories": 12,
    "failed": 0
  },
  "last_evaluation": { "at": "2026-01-02T03:04:05.000Z", "status": "completed" }
}
```

- `failed` counts titles whose latest check failed. Their earlier categories are
  kept until a later check succeeds.
- `evidence` counts the checked titles for which each kind of data was
  available. With little data, finding nothing says little about a title.
- `requests.with_categories` counts the recent requests that had a category, so
  a question to the AI about them would name it if `in_ai_prompts` were on.
- `last_evaluation.status` is `completed` or `failed`. The object is `null`
  before the first check.

---

## Queue Management

### POST /api/queue/clear-and-resync

Clear the queue and resync all libraries.

**Authentication:** Required (`read_write` permission)

**Success Response (200):**
```json
{
  "success": true,
  "message": "Queue cleared and resync started"
}
```

**Error Response (409):**
```json
{
  "error": "Sync already in progress"
}
```

**Example:**
```bash
curl -X POST http://localhost:21324/api/queue/clear-and-resync \
  -H "X-API-Key: clf_your_key"
```

---

### GET /api/queue/stats

Get queue statistics.

**Authentication:** Required (API Key or JWT)

**Success Response (200):**
```json
{
  "pending": 15,
  "processing": 1,
  "completed": 247,
  "failed": 2,
  "total": 265
}
```

**Example:**
```bash
curl -X GET http://localhost:21324/api/queue/stats \
  -H "X-API-Key: clf_your_key"
```

---

## Policy-Based Classification

### Classification Flow

1. **Authoritative Signals** (100% confidence):
   - Media already in library
   - User manual correction
   - Exact TMDB match from history

2. **Policy Evaluation** (Formula-based scoring):
   - Preset matching (40% weight)
   - Pattern matching (25% weight)
   - RAG semantic search (20% weight)
   - Historical accuracy (15% weight)

3. **Action Determination** (by confidence, with the default thresholds):
   - ≥85%: Auto-classify, when that also reaches the Auto-Classify Threshold in Settings
   - 60-84%: Prompt for confirmation
   - 40-59%: Prompt to select from top 3
   - <40%: Manual classification required

4. **AI Validation** (when AI is set up, for titles that are not placed by the formula):
   - AI confirms or adjusts suggestion

5. **Feedback & Learning**:
   - Record decision
   - Discover new patterns
   - Generate tuning suggestions

### Confidence Thresholds

**Auto-Classify Threshold (default: 85%):**

There are two of these thresholds: each policy has its own, and there is one in
Settings → Classification → Confidence for all libraries. A title is placed
without asking only when its confidence reaches both, so the higher one counts.
Below 70% Classifarr always asks. When either threshold is missing or cannot be
read, it asks too.

**Prompt Threshold (default: 60%):**

Media with confidence between 60-84% prompts the user to confirm the suggestion.

**Configure in Policies:**

The Policies page shows for each library from which score it is placed without
asking, and an administrator can change it there. Over the API it depends on the
policy: one with a stored purpose takes the command
[`update_automatic_threshold`](policies.md#change-the-automatic-threshold-of-a-policy-with-a-stored-purpose).
An older one takes both thresholds in an update:

```bash
curl -X PUT http://localhost:21324/api/policies/1 \
  -H "X-API-Key: clf_your_key" \
  -H "Content-Type: application/json" \
  -d '{
    "auto_classify_threshold": 85,
    "prompt_threshold": 60
  }'
```

---

## Examples

### Classify Media with Error Handling (JavaScript)

```javascript
async function classifyMedia(tmdbId, mediaType, title) {
  try {
    const response = await fetch('http://localhost:21324/api/classification/classify', {
      method: 'POST',
      headers: {
        'X-API-Key': process.env.CLASSIFARR_API_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        tmdb_id: tmdbId,
        media_type: mediaType,
        title: title
      })
    });
    
    if (!response.ok) {
      throw new Error(`Classification failed: ${response.status}`);
    }
    
    const result = await response.json();
    
    console.log(`Classified to: ${result.library_name}`);
    console.log(`Confidence: ${result.confidence}%`);
    console.log(`Method: ${result.method}`);
    
    return result;
  } catch (error) {
    console.error('Classification error:', error);
    throw error;
  }
}

// Usage
await classifyMedia(862, 'movie', 'Toy Story');
```

### Get Recent Classifications (Python)

```python
import requests
import os

API_URL = 'http://localhost:21324'
API_KEY = os.environ['CLASSIFARR_API_KEY']

def get_recent_classifications(limit=20):
    """Get recent classifications excluding source_library"""
    response = requests.get(
        f'{API_URL}/api/classification/history',
        headers={'X-API-Key': API_KEY},
        params={
            'limit': limit,
            'excludeMethod': 'source_library'
        }
    )
    response.raise_for_status()
    
    data = response.json()
    
    for item in data['items']:
        print(f"{item['title']} → {item['library_name']} ({item['confidence']}%)")
    
    return data['items']

# Usage
recent = get_recent_classifications(limit=10)
```

### Submit Correction

```javascript
async function correctClassification(classificationId, correctedLibraryId) {
  const response = await fetch('http://localhost:21324/api/classification/corrections', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${JWT_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      classification_id: classificationId,
      corrected_library_id: correctedLibraryId
    })
  });
  
  if (!response.ok) {
    throw new Error(`Correction failed: ${response.status}`);
  }
  
  return await response.json();
}
```

### Monitor Queue Stats

```python
import time

def monitor_queue(interval=5):
    """Monitor queue statistics in real-time"""
    while True:
        response = requests.get(
            f'{API_URL}/api/queue/stats',
            headers={'X-API-Key': API_KEY}
        )
        
        if response.ok:
            stats = response.json()
            print(f"Pending: {stats['pending']}, "
                  f"Processing: {stats['processing']}, "
                  f"Completed: {stats['completed']}, "
                  f"Failed: {stats['failed']}")
        
        time.sleep(interval)
```

---

## Failed-task metadata check

`POST /api/queue/task/:id/metadata-check` takes exactly `{}` and requires an
ordinary, active administrator session with the application's CSRF protections.
API keys and scoped tokens cannot use this endpoint. It is a diagnostic read,
not a retry, remapping or classification command. Do not call it from polling.

The response includes `taskId`, `tmdbId`, `mediaType`, `savedFailure`, `checkedAt`,
`observation` and `candidate` for the original saved record. A current 404 also
returns `identityEvidence`; other original outcomes return that field as `null`.

- `identityEvidence.reason` explains missing/conflicting source IDs, unavailable
  provider evidence, or `candidate_for_review`.
- `identityEvidence.candidate` is populated only when every saved supported
  external ID finds the same typed record and its reverse IDs agree. It is not
  approval, proof of edition equivalence, or authority for any later write.
- `identityEvidence.sources` contains the checked ID systems (`imdb_id` and/or
  `tvdb_id`), not credentials or the original webhook. `observation` contains a
  bounded failure category, HTTP status and allowlisted transport code when a
  follow-up provider read fails. No partial candidate is returned.

Checks share one ten-second provider deadline and perform at most five reads.
Task, linked request, provider configuration and administrator changes invalidate
the result. HTTP 409 requires refreshing; it does not imply anything was repaired.
All task fields, attempts and recovery budgets remain unchanged.

See the [design and evidence rules](../architecture/queue-identity-evidence-design.md)
for exact admission, response bounds and deferred repair requirements.

## Related Documentation

- [Policies API](./policies.md) - Configure classification policies
- [Authentication Guide](./authentication.md) - API keys and permissions
- [Error Handling Guide](./errors.md) - Error codes and patterns
- [Webhooks API](./webhooks.md) - Automatic classification via webhooks
