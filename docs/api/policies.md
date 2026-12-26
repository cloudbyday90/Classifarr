# Policies API

Manage classification policies, including CRUD operations and preset attachments.

---

## Endpoints

### List All Policies

**GET** `/api/policies`

Get all policies with their associated presets.

**Query Parameters:**
- `library_id` (optional) - Filter by library ID
- `active` (optional) - Filter by active status (true/false)

**Response:**

```json
{
  "success": true,
  "data": [
    {
      "id": 1,
      "library_id": 123,
      "name": "Kids Movies Policy",
      "auto_classify_threshold": 85,
      "prompt_threshold": 60,
      "require_ai_validation": true,
      "preset_weight": 0.40,
      "pattern_weight": 0.25,
      "rag_weight": 0.20,
      "history_weight": 0.15,
      "combination_mode": "weighted_average",
      "is_active": true,
      "preset_count": 5,
      "automatic_threshold": {
        "policy": 85,
        "settings": 90,
        "automatic": 90,
        "confirmation": 60,
        "revision": 3
      },
      "created_at": "2025-01-11T10:00:00Z",
      "updated_at": "2025-01-11T10:00:00Z"
    }
  ]
}
```

`automatic_threshold` says from which confidence the policy's library is placed
without asking. The details of a single policy have it too.

| Field | Meaning |
|-------|---------|
| `policy` | The policy's own threshold as the policy engine uses it. For a policy with a stored purpose that is the one saved with the purpose, not `auto_classify_threshold` of the policy |
| `settings` | The Auto-Classify Threshold in Settings |
| `automatic` | The one that counts: the higher of both, never below 70 |
| `confirmation` | From which confidence the policy asks for a confirmation. `policy` cannot be set below it |
| `revision` | The revision of the stored purpose, which a change must name. `null` for an older policy, whose thresholds are changed with an update of the policy |

A value that is unknown is `null`, and while `automatic` is `null` Classifarr asks
about every title that it scores for the library. `automatic_threshold` itself is
`null` when the server could not read the thresholds for this answer.

---

### Get Policy Details

**GET** `/api/policies/:id`

Get a specific policy with full preset details.

**Response:**

```json
{
  "success": true,
  "data": {
    "id": 1,
    "library_id": 123,
    "name": "Kids Movies Policy",
    "auto_classify_threshold": 85,
    "prompt_threshold": 60,
    "preset_weight": 0.40,
    "pattern_weight": 0.25,
    "rag_weight": 0.20,
    "history_weight": 0.15,
    "combination_mode": "weighted_average",
    "is_active": true,
    "presets": [
      {
        "preset_id": 1,
        "key": "family_friendly",
        "name": "Family Friendly",
        "category": "audience",
        "weight": 1.0,
        "signals": {
          "certifications": {
            "mode": "include",
            "values": ["G", "PG"]
          },
          "genres": {
            "mode": "require_any",
            "values": ["Animation", "Family"],
            "weight": 0.8
          }
        }
      }
    ]
  }
}
```

---

### Create Policy

**POST** `/api/policies`

Create a new policy.

**Request Body:**

```json
{
  "library_id": 123,
  "name": "Kids Movies Policy",
  "auto_classify_threshold": 85,
  "prompt_threshold": 60,
  "preset_weight": 0.40,
  "pattern_weight": 0.25,
  "rag_weight": 0.20,
  "history_weight": 0.15,
  "combination_mode": "weighted_average",
  "trust_patterns": true,
  "trust_rag": true,
  "trust_history": true,
  "preset_ids": [1, 2, 3],
  "preset_weights": {
    "1": 1.0,
    "2": 0.8,
    "3": 1.2
  }
}
```

**Note:** `preset_ids` is an array of numeric preset IDs, while `preset_weights` is an object keyed by those IDs. In JSON, object keys are always strings, so the IDs appear as `"1"`, `"2"`, `"3"` in `preset_weights` even though they correspond to the numeric IDs in `preset_ids`.

**Response:**

```json
{
  "success": true,
  "data": {
    "id": 1,
    "library_id": 123,
    "name": "Kids Movies Policy",
    ...
  }
}
```

---

### Update Policy

**PUT** `/api/policies/:id`

Update an existing policy.

**Request Body:** Same as Create Policy

**Response:**

```json
{
  "success": true,
  "data": {
    "id": 1,
    ...
  }
}
```

---

### Change the Automatic Threshold of a Policy with a Stored Purpose

**POST** `/api/policies/:id/native-intent/changes`

Change from which confidence a title is placed into the policy's library without
asking. An update of the policy refuses this threshold with `409` once the policy
has a stored purpose, because the threshold is then saved with the purpose.
Administrators only.

**Headers:**
- `Idempotency-Key` (required) - A quoted key of your own for this change, such as
  `"6fe3d170-9390-4ec5-95f7-42ad6f8ec777"`. When no answer arrives, send the same
  request with the same key again: it is saved once.

**Request Body:**

```json
{
  "expected_revision": 3,
  "change_commands": [
    { "command_id": "update_automatic_threshold", "values": [80] }
  ]
}
```

- `expected_revision`: `automatic_threshold.revision` of the policy
- `values`: One whole number from 70 to 95, not below `automatic_threshold.confirmation`

The change makes a new revision of the stored purpose. The purpose itself, its
limits, the routing target and every other setting are carried over as they are.
Open questions stay open and nothing that was decided is decided again.

**Response:** `200` with `change.newIntentVersion`, the new revision. Otherwise:

| Status | `code` | Meaning |
|--------|--------|---------|
| `400` | `POLICY_AUTOMATIC_THRESHOLD_BELOW_CONFIRMATION` | The value is below the one from which the policy asks for a confirmation |
| `400` | `POLICY_NATIVE_INTENT_CHANGE_RETRYABLE` | The value is not a whole number from 70 to 95, or the request also has `update_review_triggers`, which saves the same threshold |
| `409` | `POLICY_NATIVE_INTENT_CHANGE_STALE_REVISION` | Somebody else changed the policy in the meantime. Read it again |

---

### Delete Policy

**DELETE** `/api/policies/:id`

Delete a policy (soft delete - marks as inactive).

**Response:**

```json
{
  "success": true,
  "message": "Policy deleted successfully"
}
```

---

### Get Policy Presets

**GET** `/api/policies/:id/presets`

Get all presets attached to a policy.

**Response:**

```json
{
  "success": true,
  "data": [
    {
      "preset_id": 1,
      "key": "family_friendly",
      "name": "Family Friendly",
      "category": "audience",
      "weight": 1.0,
      "signals": {...}
    }
  ]
}
```

---

### Attach Preset to Policy

**POST** `/api/policies/:id/presets`

Attach a preset to a policy.

**Request Body:**

```json
{
  "preset_id": 5,
  "weight": 1.2
}
```

**Response:**

```json
{
  "success": true,
  "message": "Preset attached successfully"
}
```

---

### Remove Preset from Policy

**DELETE** `/api/policies/:id/presets/:presetId`

Remove a preset from a policy.

**Response:**

```json
{
  "success": true,
  "message": "Preset removed successfully"
}
```

---

### Check Genre Names

**POST** `/api/policies/genre-checks`

Ask which genre names a movie or TV policy can be checked against. The policy
editor uses this to point out genres that cannot be checked. Nothing is saved.

**Request Body:**

```json
{
  "media_type": "tv",
  "genres": ["Drama", "Horror", "Fantasy", "Cosy evenings"]
}
```

- `media_type`: `movie` or `tv`
- `genres`: 1 to 100 names of at most 120 characters

**Response:**

```json
{
  "mediaType": "tv",
  "checks": [
    { "genre": "Drama", "statusId": "checkable", "widerGenre": null },
    { "genre": "Horror", "statusId": "not_available_for_media_type", "widerGenre": null },
    { "genre": "Fantasy", "statusId": "wider_genre_only", "widerGenre": "Sci-Fi & Fantasy" },
    { "genre": "Cosy evenings", "statusId": "not_recognized", "widerGenre": null }
  ]
}
```

See [Genres And Age Ratings](../architecture/policy-constraint-semantics.md#genres-and-age-ratings)
for the effect of each status on a policy.

---

## Validation Rules

### Policy Creation/Update

- `name`: Required, 1-100 characters
- `auto_classify_threshold`: 0-95. Below 70 it has no effect, because Classifarr always asks below 70
- `prompt_threshold`: 0-95, not above `auto_classify_threshold`
- `require_ai_validation`: Not used. It is accepted and stored so that existing clients, policies and backups keep working, but it changes nothing about how a title is classified. New clients should leave it out: a new policy then stores `true`, and an update keeps the stored value. An update of a policy with an active declared intent refuses it with `409`, as it refuses the other older settings.
- Weights are configurable per policy; for `weighted_average` mode it is recommended (but not required) that `preset_weight + pattern_weight + rag_weight + history_weight` is approximately 1.0
- `combination_mode`: One of `best_match`, `average`, `weighted_average`, `require_all`

### Preset Attachment

- `preset_id`: Must exist in `content_presets` table
- `weight`: 0.0-2.0 (allows boosting/reducing individual presets)
- Cannot attach same preset twice to same policy

---

## Examples

### Create a Kids Policy

```bash
curl -X POST http://localhost:21324/api/policies \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "library_id": 123,
    "name": "Kids Movies",
    "auto_classify_threshold": 90,
    "prompt_threshold": 70,
    "preset_ids": [1, 2, 3],
    "preset_weights": {
      "1": 1.0,
      "2": 1.0,
      "3": 0.8
    }
  }'
```

### Update Thresholds

For an older policy. One with a stored purpose takes
[`update_automatic_threshold`](#change-the-automatic-threshold-of-a-policy-with-a-stored-purpose)
instead.

```bash
curl -X PUT http://localhost:21324/api/policies/1 \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "auto_classify_threshold": 85,
    "prompt_threshold": 65
  }'
```

### Add Preset to Policy

```bash
curl -X POST http://localhost:21324/api/policies/1/presets \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "preset_id": 10,
    "weight": 1.2
  }'
```
