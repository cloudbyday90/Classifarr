# Upgrade maintenance view

December 11, 2026. Unit P0-6b of the
[UUIDv7 key replacement program](uuidv7-key-replacement-program-design.md).
[P0-6a](uuidv7-upgrade-maintenance-plumbing-design.md) starts a minimal upgrade
maintenance server when an update is held, and leaves it with exit 79. This unit
adds what the operator sees and what notices a cleared hold: a coordinator that
re-checks the hold, the administrator status route, and the client upgrade page
and router guard. No schema change, no migration file and no database write.

## Settled scope

- The pre-contract sequence runs automatically once its preconditions pass, with
  administrator cancel and retry. The sequence arrives in P0-7 to P0-9. This
  unit fixes the step model, the saved-status fields and the action surface, so
  those units fill them instead of reshaping them.
- When every reason has cleared, the coordinator calls P0-6a's ready request.
  The page tells the operator in plain words what follows, for both re-run modes.
- Reason ids come only from the closed set, with fixed copy. Signed out, the
  page shows that copy and nothing specific to the install. Signed in, it may
  show the server version.
- Restore mode takes precedence, in the server (P0-6a) and in the router guard.

## Coordinator

`server/src/services/upgradeCoordinator.mjs` owns the upgrade state for the life
of the upgrade process.

### Cadence and bounds

| Property | Value | Why |
| --- | --- | --- |
| Interval | 30 s after the previous check settles | The reconciler's planned cadence (P0-7) and the reclassification coordinator's. A hold that clears underneath the process reaches the ready exit within about half a minute, without a restart or operator command |
| First check | One interval after the start assessment | `startUpgradeServer` has just assessed; checking again at once proves nothing |
| One check | `assessUpgradeHold`: one pooled connection, `BEGIN READ ONLY`, 5 s statement and 1 s lock limits, session destroyed | Reused unchanged from P0-6a. The pool's 5 s connect limit bounds the wait for a connection |
| Concurrency | Single-flight: `checkNow` joins a check in flight; the timer is armed only after a check settles | Two checks can never overlap or race the ready request |
| Cost | At most 2,880 short read-only transactions a day, on a process with no other workers | Negligible beside the 30 s health probe |
| Writes | None | The logger is not bound to the database, and P0-7 adds the work table |

The timer is unreferenced, so it never keeps the process alive.

### Outcomes

| Check result | Effect |
| --- | --- |
| Reasons left | `state.setReasons(reasons)`, so setup status and the page follow; no ready request |
| No reason left | `state.setReasons([])`, `state: 'ready'`, then `requestRerun('cleared')` exactly once; no further checks |
| Assessment throws | Reasons unchanged, `check.failure: 'assessment_failed'` with `lastFailedAt`, a warning on stdout, the next check one interval later |
| Unknown reason or malformed result | Treated as a failed check: `setReasons` refuses anything outside the closed set, so a bad result can never look like a cleared hold |

### Cancellation

`stop()` clears the timer and refuses further checks. A check already running
finishes within its own limits, and its result is discarded: no state change
and no ready request. `startUpgradeServer` stops the coordinator on SIGTERM and
SIGINT, and when HTTP fails to listen.

### Step model and action hooks

| Step | Filled by |
| --- | --- |
| `reconcile` | P0-7 (`schema_upgrade_work`, kind `key_backfill` and `reference_reconcile`) |
| `backup` | P0-8 (`pre_contract_dump`) |
| `verify` | P0-8 (dump verification) |
| `apply` | P0-9 (`contract_gate`) |

Each step reports `{ id, status, progress, updatedAt }`. Status values are the
work-row states P0-7 defines (`pending`, `running`, `paused`, `complete`,
`failed`, `cancelled`). `progress` is `null` or `{ done, total }`. Today every
step is `pending` with no progress.

`cancel()` and `retry()` exist and return
`{ accepted: false, code: 'action_unavailable', action, reason }`. The status
lists both with `available: false` and the reason (`nothing_running`,
`nothing_to_retry`). P0-7 adds pause and resume, and P0-8 adds attest and delete,
to the same list.

### Wiring

`startUpgradeServer` now defaults `startCoordinator` to `startUpgradeCoordinator`
and calls it before HTTP is created. The context gains `schemaEnvironment`,
`assessment` (the start result, so `lastCheckedAt`, `heldBefore` and `postgres`
are known before the first scheduled check) and `assess` (the same injectable
function). A coordinator with `getStatus` makes the server mount the status
route. A ready request before the server listens exits at once, as P0-6a
defined.

## Status route

`GET /api/upgrade/status`, in `server/src/routes/upgrade.mjs`, mounted by
`createUpgradeApp` at `/api/upgrade` before the 503 fence. Any other
`/api/upgrade` path falls through to the fence.

| Check | Order | Result |
| --- | --- | --- |
| `Cache-Control: no-store` | First, on every answer | Inherited from the `/api` middleware and set again by the route |
| `X-API-Key` header present | Before anything else | 403 |
| No administrator in the database | Before the limiter | 503 `UPGRADE_SIGN_IN_UNAVAILABLE`, the sign-in routes' answer |
| Rate limit | Before token verification | 20 a minute per client, 429 |
| Session | `authenticateToken` | 401 without a token, 403 for an invalid one |
| Authority | `role: 'admin'`, `type: 'access'`, no `token_use` | Otherwise 403 |
| Query parameters | Any | 400 |

This follows `librariesRouteMigrationDiagnostics.mjs`. The upgrade server has
no API key middleware, so the header test is what refuses keys. The page polls
every 10 seconds, six requests a minute. The limit leaves room for three tabs.

### Shape

```json
{
  "mode": "upgrade",
  "state": "held",
  "reasons": [{ "id": "postgres_version_unsupported",
    "postgres": { "versionNum": 170004, "major": 17, "minimumMajor": 18, "supported": false } }],
  "heldBefore": "20261211_120000_example.sql",
  "steps": [{ "id": "reconcile", "status": "pending", "progress": null, "updatedAt": null }],
  "progress": { "stepsComplete": 0, "stepsTotal": 4 },
  "lastError": null,
  "actions": [{ "id": "cancel", "available": false, "unavailableReason": "nothing_running" }],
  "rerun": "supervisor",
  "check": { "intervalMs": 30000, "lastCheckedAt": "…", "nextCheckAt": "…", "lastFailedAt": null, "failure": null }
}
```

`steps` always lists all four, and `actions` both. Install-specific detail
(`postgres`, `heldBefore`) appears only here, behind an administrator session,
as P0-6a's disclosure rule requires. `lastError` is `{ reasonId, at }` keyed by
the closed reason set, so P0-7 to P0-9 report failures without free text.

### Action routes: omitted

No `POST /api/upgrade/*` route is mounted, not even as a 409 stub.

- No action has anything to act on. A stub would be dead surface with its own
  CSRF, authorization and rate-limit tests and documentation, all rewritten when
  the real action lands.
- Each real action needs its own replay contract. Cancel must name the work it
  cancels and the revision it saw, so a repeated or late request cannot cancel
  the next attempt. A generic stub would fix the wrong request shape early.
- The status already advertises each action with `available: false` and a
  reason, so the page renders it, disabled, with an explanation. Adding the
  route later is additive. Until then the paths answer 503
  `UPGRADE_MAINTENANCE_ACTIVE` like any other fenced path.

## Client

### Router guard

1. Setup pages still pass through first, as before.
2. `operatingMode === 'restore'`: anything other than sign-in and the restore
   page goes to the restore page. `/upgrade` is included, so restore wins.
3. `operatingMode === 'upgrade'`: sign-in and `/upgrade` pass; everything else
   goes to `/upgrade`. This comes before `setupRequired` (which upgrade setup
   status reports as `false`) and before any session check, because the page
   has a signed-out state of its own.
4. Outside upgrade maintenance, `/upgrade` goes to `/`.

### API module

`client/src/api/upgradeApi.js` has three calls, all with `skipAutomaticRetry`
and a 10 s timeout, so the page owns its cadence and back-off and is never sent
to the sign-in page by the transport:

- `getUpgradeModeSummary`: the public `/api/setup/status`.
- `getUpgradeStatus`: the status route.
- `resumeUpgradeSession`: one `POST /api/auth/refresh`, so an administrator
  whose access token has expired but whose sign-in cookie is valid keeps seeing
  progress.

### Page

`client/src/views/UpgradeMaintenance.vue` uses the restore page's layout, card
styles and its `role="status"` / `aria-atomic` live region. Copy, step and
action labels are in `client/src/utils/upgradeMaintenancePresentation.js`. A
server test compares its reason copy with `UPGRADE_HOLD_REASON_COPY`.

Who is looking is decided by the status route's answer:

| Answer | State | Shown |
| --- | --- | --- |
| 200 | Administrator | Reasons with detail, steps, progress, last problem, actions, what happens next, the check |
| 401 (after one refresh attempt) | Signed out | Reason copy and a sign-in link back to `/upgrade` |
| 403 | Signed in without administrator rights | Reason copy and a sign-in link |
| 503 `UPGRADE_SIGN_IN_UNAVAILABLE` | No administrator in the database | Reason copy and why sign-in is unavailable; no link |

Signed out, without administrator rights or without sign-in, polling reads only
the public summary.

**Polling.** Every 10 s, after the previous poll settles. Each failure doubles
the delay, up to 60 s, and a success resets it. The page stops while hidden and
polls at once when visible again. Unmounting aborts the request in flight and
clears the timer.

**Leaving.** When the setup summary no longer reports `upgrade`, the page
replaces itself with `/`, and the guard takes over. A lost connection while
`ready` is explained as the restart it is.

**Signed-in reason line.** `postgres_version_unsupported` uses P0-5's
`getPostgresVersionPresentation`, so its sentence matches System Information
word for word: "PostgreSQL 18 or newer is required. This server reports 17.4.
Embedded installs upgrade automatically; for an external server, upgrade
PostgreSQL and restart Classifarr." Signed out, the sentence without the version
is used.

### Browser test

The restore page has no Playwright smoke, so none is added here, as the spec
allows. The component and guard tests cover each state.

## Not in this unit

Action routes; any producer of a step status, progress or `lastError`; the
`schema_upgrade_work` table; a "Check now" action; wiring the selected
deployment (see the P0-6a limits).
