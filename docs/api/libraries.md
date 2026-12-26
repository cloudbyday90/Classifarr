# Libraries API

Manage Radarr and Sonarr library configurations. Libraries are the core organizational unit in Classifarr, representing different media collections (e.g., "Kids Movies", "4K Movies", "TV Shows").

---

## Table of Contents

1. [Overview](#overview)
2. [Endpoints](#endpoints)
3. [Library Object](#library-object)
4. [Error Handling](#error-handling)
5. [Examples](#examples)

---

## Overview

The Libraries API provides endpoints to:

- **List** all configured libraries
- **Get** detailed library information with sync status
- **Update** library configuration
- **Delete** libraries
- **Trigger** library syncs (see [Media Sync API](./media-sync.md))

### Authentication

All library endpoints require authentication via JWT token or API key.

**Write operations** (PUT, DELETE, POST sync) require `read_write` permission.

---

## Endpoints

### GET /api/libraries

List all libraries with media server information.

**Authentication:** Required (API Key or JWT)

**Query Parameters:** None

**Success Response (200):**
```json
[
  {
    "id": 1,
    "name": "Kids Movies",
    "media_type": "movie",
    "arr_type": "radarr",
    "arr_id": 1,
    "media_server_id": 1,
    "media_server_name": "Plex",
    "media_server_type": "plex",
    "root_folder": "/movies/kids",
    "quality_profile_id": 4,
    "is_active": true,
    "priority": 100,
    "created_at": "2026-01-15T10:00:00Z",
    "updated_at": "2026-01-15T10:00:00Z"
  },
  {
    "id": 2,
    "name": "4K Movies",
    "media_type": "movie",
    "arr_type": "radarr",
    "arr_id": 2,
    "media_server_id": 1,
    "media_server_name": "Plex",
    "media_server_type": "plex",
    "root_folder": "/movies/4k",
    "quality_profile_id": 7,
    "is_active": true,
    "priority": 90,
    "created_at": "2026-01-15T10:00:00Z",
    "updated_at": "2026-01-15T10:00:00Z"
  }
]
```

**Example:**
```bash
curl -X GET http://localhost:21324/api/libraries \
  -H "X-API-Key: clf_your_key"
```

---

### GET /api/libraries/:id

Get detailed information about a specific library, including item count and sync status.

The existing `ingestion_status` includes optional `sourceRecovery` (`null` when no
current shared outage exists). It is a stored read: no provider request or recovery
work is started. `sourceRecovery` contains only `state` (`open`, `probing`, `review`),
fixed `reason`, `attempts` (0–5), and nullable `retryAt`. This supplements, rather
than replaces, library ownership and import state. Disabled, unknown-owner and
completed libraries retain their own status. Neither a successful source probe nor
a due timestamp proves that a library import is complete.

For waiting imports, show the later of library `retryAt` and source `retryAt` as
eligibility, not a guaranteed start time. `review` requires checking media-server
health/proxy behavior and correcting connection settings; it has no scheduled
retry. Do not fabricate a progress percentage for waiting or unknown totals.

Content sync may defer with `source_content_cooldown`, `source_content_probe_busy`,
`source_content_review` or `source_content_changed`. Manual sync does not bypass
the shared content wait. Catalog discovery has separate recovery semantics; a
catalog success does not establish healthy media or collection pagination.

**Authentication:** Required (API Key or JWT)

**Parameters:**

| Name | Type | Required | Description |
|------|------|----------|-------------|
| `id` | integer | Yes | Library ID |

**Success Response (200):**
```json
{
  "id": 1,
  "name": "Kids Movies",
  "media_type": "movie",
  "arr_type": "radarr",
  "arr_id": 1,
  "media_server_id": 1,
  "root_folder": "/movies/kids",
  "quality_profile_id": 4,
  "is_active": true,
  "priority": 100,
  "item_count": 247,
  "sync_status": {
    "status": "completed",
    "items_processed": 247,
    "items_total": 247
  },
  "created_at": "2026-01-15T10:00:00Z",
  "updated_at": "2026-01-15T10:00:00Z"
}
```

**Error Responses:**

- `404 Not Found` - Library doesn't exist
  ```json
  {
    "error": "Library not found"
  }
  ```

**Example:**
```bash
curl -X GET http://localhost:21324/api/libraries/1 \
  -H "X-API-Key: clf_your_key"
```

**Error Handling:**
```javascript
async function getLibrary(id) {
  const response = await fetch(`${API_URL}/api/libraries/${id}`, {
    headers: { 'X-API-Key': API_KEY }
  });
  
  if (response.status === 404) {
    console.log('Library not found - may have been deleted');
    return null;
  }
  
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  
  return await response.json();
}
```

---

### PUT /api/libraries/:id

Update library configuration.

**Authentication:** Required (`read_write` permission)

**Parameters:**

| Name | Type | Required | Description |
|------|------|----------|-------------|
| `id` | integer | Yes | Library ID |

**Request Body:**

All fields are optional. Only provided fields will be updated.

```json
{
  "name": "Kids & Family Movies",
  "priority": 95,
  "arr_type": "radarr",
  "arr_id": 1,
  "root_folder": "/movies/kids",
  "quality_profile_id": 5,
  "is_active": true
}
```

| Field | Type | Description |
|-------|------|-------------|
| `name` | string | Library display name |
| `priority` | integer | Priority for classification (higher = preferred) |
| `arr_type` | string | `radarr` or `sonarr` |
| `arr_id` | integer | ID of the Radarr/Sonarr instance |
| `root_folder` | string | Path to root folder in *arr |
| `quality_profile_id` | integer | Quality profile ID in *arr |
| `is_active` | boolean | Whether library is active for classification |

**Success Response (200):**
```json
{
  "id": 1,
  "name": "Kids & Family Movies",
  "media_type": "movie",
  "arr_type": "radarr",
  "arr_id": 1,
  "media_server_id": 1,
  "root_folder": "/movies/kids",
  "quality_profile_id": 5,
  "is_active": true,
  "priority": 95,
  "created_at": "2026-01-15T10:00:00Z",
  "updated_at": "2026-02-01T12:30:00Z"
}
```

**Error Responses:**

- `404 Not Found` - Library doesn't exist
  ```json
  {
    "error": "Library not found"
  }
  ```

- `401 Unauthorized` - Missing authentication or insufficient permissions

**Example:**
```bash
curl -X PUT http://localhost:21324/api/libraries/1 \
  -H "X-API-Key: clf_your_key" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Kids & Family Movies",
    "priority": 95
  }'
```

---

### DELETE /api/libraries/:id

Delete a library.

**Authentication:** Required (`read_write` permission)

**Note:** This is typically a soft delete or may fail if the library has associated data. Check your implementation.

**Parameters:**

| Name | Type | Required | Description |
|------|------|----------|-------------|
| `id` | integer | Yes | Library ID |

**Success Response (200):**
```json
{
  "success": true,
  "message": "Library deleted successfully"
}
```

**Error Responses:**

- `404 Not Found` - Library doesn't exist
  ```json
  {
    "error": "Library not found"
  }
  ```

**Example:**
```bash
curl -X DELETE http://localhost:21324/api/libraries/1 \
  -H "X-API-Key: clf_your_key"
```

---

### POST /api/libraries/:id/sync

**Deprecated:** Use `POST /api/media-sync/sync/:libraryId` instead.

See [Media Sync API](./media-sync.md) for details.

---

### GET /api/libraries/pending-suggestions

Get libraries with pending pattern suggestions (for dashboard widgets).

**Authentication:** Required (API Key or JWT)

**Success Response (200):**
```json
{
  "totalPending": 15,
  "libraries": [
    {
      "library_id": 1,
      "library_name": "Kids Movies",
      "pending_count": 8,
      "detected_patterns": ["Disney", "Pixar", "DreamWorks"],
      "last_analyzed": "2026-02-01T10:00:00Z"
    },
    {
      "library_id": 2,
      "library_name": "TV Shows",
      "pending_count": 7,
      "detected_patterns": ["NBC", "HBO"],
      "last_analyzed": "2026-02-01T09:30:00Z"
    }
  ]
}
```

**Example:**
```bash
curl -X GET http://localhost:21324/api/libraries/pending-suggestions \
  -H "X-API-Key: clf_your_key"
```

---

### GET /api/libraries/placement-pauses

Shows for which libraries automatic placement is paused. A library is paused when more than `limit.corrected` of
its last `limit.of` automatic placements were corrected. Only libraries that had automatic placements are listed.

**Authentication:** Required (API Key or JWT). At most 120 requests in 15 minutes.

**Success Response (200):**
```json
{
  "version": "placement_pauses.v1",
  "limit": { "corrected": 2, "of": 20 },
  "libraries": [
    { "library_id": 1, "library_name": "Movies", "media_type": "movie", "paused": true, "corrected": 3, "placements": 20, "resumed_at": null }
  ]
}
```

`placements` counts the placements since the last resume, up to 20. `resumed_at` is the time of that resume, or `null`.

---

### POST /api/libraries/:id/placement-pause/resume

Lets a paused library receive automatic placements again. The count starts over. Titles that are waiting stay
questions. For a library that is not paused, nothing changes.

**Authentication:** Administrator session. API keys are refused. At most 30 requests in 15 minutes.

**Success Response (200):** the entry of the library, as in the list above.

**Errors:** 400 for an invalid library ID, 403 without an administrator session, 404 when the library does not exist.

---

### GET /api/stats/library-contents

How well scoring from library contents does on this installation's own libraries.
Classifarr tests it in the background: it takes titles that the libraries already
hold, asks where each would go if it were requested now, and counts how often the
answer is a library that has the title. The title itself is not used for its own
answer. Nothing here changes where a title goes.

A test runs once a day, after a library sync when the last test is at least six
hours old, and when a library is added or removed. It is skipped when nothing
changed. This endpoint only reads the saved result and never starts a test.

**Authentication:** an administrator (JWT), or an API key with `admin` permission.
Others get `403`. No query parameters are accepted (`400`). The response is
sent with `Cache-Control: no-store`.

**Success Response (200):**
```json
{
  "version": "library_contents_self_check_status.v1",
  "checkedAt": "2027-01-02T12:00:00.000Z",
  "mediaTypes": [
    {
      "mediaType": "movie",
      "status": "complete",
      "reason": null,
      "since": "2027-01-02T06:10:00.000Z",
      "nextCheckAt": "2027-01-03T06:10:00.000Z",
      "progress": null,
      "libraries": [{ "id": 1, "name": "Kids Movies" }, { "id": 2, "name": "Movies" }],
      "testedAt": "2027-01-02T06:10:00.000Z",
      "confirmedAt": "2027-01-02T06:10:00.000Z",
      "report": {
        "version": "library_contents_self_check.v1",
        "formulaVersion": "library_contents_score_v1",
        "mediaType": "movie",
        "libraryIds": [1, 2],
        "titles": { "total": 1000, "tested": 1000, "comparable": 1000 },
        "descriptions": { "status": "available", "titles": 990, "prepared": 988 },
        "contents": { "titles": 1000, "right": 930, "averagePerLibrary": 0.9 },
        "strong": { "titles": 700, "right": 690 },
        "categories": { "titles": 240, "right": 228, "rightWithout": 221, "gained": 9, "lost": 2 },
        "alternatives": {
          "largestLibrary": { "libraryId": 2, "titles": 1000, "right": 750, "averagePerLibrary": 0.5 },
          "earlierAnswers": null
        },
        "currentScoring": {
          "status": "compared",
          "reason": null,
          "leftOut": ["similar_titles", "learned_patterns", "earlier_placements"],
          "titles": 300,
          "current": { "right": 210, "averagePerLibrary": 0.72, "withoutLibrary": 4 },
          "contents": { "right": 264, "averagePerLibrary": 0.86 }
        },
        "operatorAnswers": { "status": "none", "kinds": {} },
        "bands": [
          { "from": 0, "to": 40, "titles": 0, "right": 0 },
          { "from": 40, "to": 60, "titles": 40, "right": 24 },
          { "from": 60, "to": 85, "titles": 130, "right": 104 },
          { "from": 85, "to": 95, "titles": 180, "right": 164 },
          { "from": 95, "to": 100, "titles": 650, "right": 638 }
        ],
        "libraries": [
          {
            "libraryId": 1, "titles": 250, "small": false, "tested": 250, "right": 210,
            "levels": [
              { "level": 85, "titles": 200, "agreed": 188 },
              { "level": 90, "titles": 180, "agreed": 173 },
              { "level": 95, "titles": 150, "agreed": 148 },
              { "level": 98, "titles": 110, "agreed": 110 },
              { "level": 99, "titles": 80, "agreed": 80 }
            ],
            "verified": { "level": 95, "titles": 150, "agreed": 148, "status": "verified", "lowerBound": 0.9605 }
          }
        ],
        "pairs": [
          { "libraryIds": [1, 2], "titles": [250, 750], "correct": [210, 720], "separable": true, "lowerBound": 0.8723 }
        ],
        "sources": [{ "source": "genres", "missing": 3, "failed": 0, "unusable": 0 }]
      }
    }
  ]
}
```

`mediaTypes` always has `movie` and then `tv`. The example shows one of them, one
library and one source.

| Field | Meaning |
| --- | --- |
| `status` | `never_run`, `running`, `waiting`, `complete`, `not_possible` or `failed` |
| `reason` | `null` or a [reason](#library-contents-reasons) |
| `since` | Since when the saved test has been in its state; `null` before the first run |
| `nextCheckAt` | The time from which a test is due again; `null` before the first run |
| `progress` | `{ "tested", "total" }` of a test that is running or was interrupted, otherwise `null` |
| `libraries` | The active libraries of the media type with their current names |
| `testedAt` | When the titles of `report` were tested; `null` without a report |
| `confirmedAt` | When Classifarr last saw that `report` still fits the libraries; `null` without a report |
| `report` | The last report, also while a new test is running, waiting or has failed. `null` when there is none, or when it was made for other libraries or another version of the formula |

The report has numbers and library IDs only. It names no title.

| Field | Meaning |
| --- | --- |
| `titles.total` | Different titles in the libraries. Placements that Classifarr made itself count after someone confirmed them or after 14 days |
| `titles.tested` | Titles that were tested: all of them up to about 22,000. In larger installations a fixed sample, with every small library tested completely or nearly so |
| `titles.comparable` | Tested titles that are an equal share of every library. Everything that adds up several libraries counts only these |
| `descriptions` | `titles` with a description, `prepared` descriptions that can be compared, and whether comparing them was `available` or `failed` |
| `contents` | How many comparable titles were `right`. `averagePerLibrary` is the mean of the libraries' own shares from 0 to 1, or `null` |
| `strong` | The titles that the score is sure about, and how many of those were right |
| `categories` | The comparable titles with a content category that could be compared: how many were `right`, how many would be without the category (`rightWithout`), and how many are right only with it (`gained`) or only without it (`lost`) |
| `alternatives` | The same titles, always answered with one library: the one with the most titles, or the one operators chose most often. `null` when there is none |
| `currentScoring` | Both ways of scoring on the same titles with the same facts. `leftOut` lists what neither or only a live request gets, so these numbers are lower than for live requests. `withoutLibrary` counts titles that the current scoring had no library for. `{ "status": "not_compared", "reason" }` when there was no comparison: `no_rules`, `no_titles` or `not_available` |
| `operatorAnswers` | Titles that an operator confirmed or corrected, counted apart from the rest. `status` is `scored`, `none` or `not_readable`. `kinds` has `confirmation` and `correction`, each with `{ "titles", "right" }` for `contents`, `largestLibrary` and `earlierAnswers` |
| `bands` | How often the score was right by how high it was |
| `libraries[].right` | Tested titles of this library that were answered with a library that has them |
| `libraries[].small` | The library has fewer than 30 titles, which is too few to judge by |
| `libraries[].levels` | Titles that this library was the answer for with at least this score, and how many of them it has |
| `libraries[].verified` | The lowest level that proved reliable. `status` is `verified`, `not_reliable` or `too_few_titles`; `level` is `null` unless it is `verified` |
| `pairs` | For two libraries, in the order of `libraryIds`: their tested titles, how many fitted their own library better than the other, and whether the two can be told apart. While one of them has fewer than 30 tested titles, the other decides alone |
| `sources` | For each fact, the comparable titles that lacked it (`missing`), could not get it (`failed`) or had nothing to compare it with (`unusable`) |

#### Library contents reasons

| Reason | Meaning |
| --- | --- |
| `busy` | Waiting: a sync, a request or another background test is running |
| `memory_pressure`, `memory_unknown` | Waiting: too little free memory, or it could not be measured |
| `paused` | Waiting: a long test makes room for other work and continues within a minute |
| `interrupted` | Waiting: Classifarr stopped during the test; it continues where it was |
| `libraries_changed`, `formula_changed` | Waiting: the last report no longer fits |
| `no_libraries`, `no_titles` | Not possible: there is nothing to test |
| `too_much_content` | Not possible: more than 64 libraries, 50,000 titles or 250,000 different facts |
| `too_many_descriptions` | Not possible: the prepared descriptions need more than 512 MB of memory |
| `deadline`, `test_failed` | Failed: it is tried again after five minutes, then after longer and longer times up to about five hours |
| `report_not_readable` | Failed: the saved report cannot be read; the next test replaces it |

**Error Response (503):** `{ "error": "Library contents results are unavailable" }`

---

## Library Object

### Field Reference

| Field | Type | Description |
|-------|------|-------------|
| `id` | integer | Unique library identifier |
| `name` | string | Display name (e.g., "Kids Movies") |
| `media_type` | string | `movie` or `tv` |
| `arr_type` | string | `radarr` or `sonarr` |
| `arr_id` | integer | Foreign key to Radarr/Sonarr instance |
| `media_server_id` | integer | Foreign key to media server (Plex/Emby/Jellyfin) |
| `media_server_name` | string | Media server name (from join) |
| `media_server_type` | string | `plex`, `emby`, or `jellyfin` |
| `root_folder` | string | Root folder path in *arr |
| `quality_profile_id` | integer | Quality profile ID in *arr |
| `is_active` | boolean | Whether library is enabled for classification |
| `priority` | integer | Higher priority = preferred for classification |
| `item_count` | integer | Number of items synced from media server (only in GET /:id) |
| `sync_status` | object | Current sync status (only in GET /:id) |
| `created_at` | string | ISO 8601 timestamp |
| `updated_at` | string | ISO 8601 timestamp |

### Priority System

Libraries with **higher priority** values are preferred during classification when multiple libraries match.

**Default Priority:** `100`

**Example:**
- Kids Movies: priority `100`
- 4K Movies: priority `90`
- General Movies: priority `80`

If a kids movie matches both "Kids Movies" and "General Movies", it will be classified to "Kids Movies" due to higher priority.

---

## Error Handling

### 404 - Library Not Found

**Scenario:** Accessing a library that doesn't exist or was deleted.

**Affected Endpoints:**
- `GET /api/libraries/:id`
- `PUT /api/libraries/:id`
- `DELETE /api/libraries/:id`

**Response:**
```json
{
  "error": "Library not found"
}
```

**Best Practice:**

Handle 404 gracefully - the library may have been deleted by another user/process:

```javascript
async function updateLibrary(id, updates) {
  try {
    const response = await fetch(`${API_URL}/api/libraries/${id}`, {
      method: 'PUT',
      headers: {
        'X-API-Key': API_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(updates)
    });
    
    if (response.status === 404) {
      // Library no longer exists - refresh library list
      console.warn('Library was deleted');
      await refreshLibraryList();
      return null;
    }
    
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    
    return await response.json();
  } catch (error) {
    console.error('Failed to update library:', error);
    throw error;
  }
}
```

### 401 - Unauthorized

Missing or invalid authentication. See [Authentication Guide](./authentication.md).

### 403 - Forbidden

Attempting a write operation with `read_only` API key.

**Solution:** Use an API key with `read_write` permission.

---

## Examples

### List All Libraries (JavaScript)

```javascript
async function listLibraries() {
  const response = await fetch('http://localhost:21324/api/libraries', {
    headers: {
      'X-API-Key': process.env.CLASSIFARR_API_KEY
    }
  });
  
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  
  const libraries = await response.json();
  
  // Group by media type
  const movies = libraries.filter(lib => lib.media_type === 'movie');
  const tv = libraries.filter(lib => lib.media_type === 'tv');
  
  console.log(`Found ${movies.length} movie libraries and ${tv.length} TV libraries`);
  
  return { movies, tv };
}
```

### Get Library Details (Python)

```python
import requests
import os

CLASSIFARR_URL = 'http://localhost:21324'
API_KEY = os.environ['CLASSIFARR_API_KEY']

def get_library(library_id):
    """Get library details with error handling"""
    response = requests.get(
        f'{CLASSIFARR_URL}/api/libraries/{library_id}',
        headers={'X-API-Key': API_KEY}
    )
    
    if response.status_code == 404:
        print(f'Library {library_id} not found')
        return None
    
    response.raise_for_status()
    library = response.json()
    
    print(f"Library: {library['name']}")
    print(f"Items: {library['item_count']}")
    print(f"Sync Status: {library['sync_status']['status']}")
    
    return library

# Usage
library = get_library(1)
```

### Update Library Priority (cURL)

```bash
# Increase priority for preferred library
curl -X PUT http://localhost:21324/api/libraries/1 \
  -H "X-API-Key: clf_your_key" \
  -H "Content-Type: application/json" \
  -d '{
    "priority": 100
  }'
```

### Deactivate Library Temporarily

```bash
# Disable library without deleting it
curl -X PUT http://localhost:21324/api/libraries/3 \
  -H "X-API-Key: clf_your_key" \
  -H "Content-Type: application/json" \
  -d '{
    "is_active": false
  }'
```

### Check Sync Status Before Classification

```javascript
async function ensureLibrarySynced(libraryId) {
  const library = await fetch(
    `http://localhost:21324/api/libraries/${libraryId}`,
    { headers: { 'X-API-Key': API_KEY } }
  ).then(r => r.json());
  
  const syncStatus = library.sync_status?.status;
  
  if (!syncStatus || syncStatus === 'failed') {
    console.warn(`Library ${library.name} not synced - triggering sync`);
    // Trigger sync (see Media Sync API)
    await fetch(
      `http://localhost:21324/api/media-sync/sync/${libraryId}`,
      { 
        method: 'POST',
        headers: { 'X-API-Key': API_KEY }
      }
    );
    return false;
  }
  
  if (syncStatus === 'in_progress') {
    console.log(`Library ${library.name} sync in progress`);
    return false;
  }
  
  return true; // Synced and ready
}
```

---

## Related Documentation

- [Media Sync API](./media-sync.md) - Sync library items from media server
- [Authentication Guide](./authentication.md) - API keys and permissions
- [Error Handling Guide](./errors.md) - Error codes and retry strategies
- [Policies API](./policies.md) - Associate policies with libraries
