# Upgrade maintenance view outcome

Upgrade maintenance now explains itself in the browser and notices a cleared
hold on its own. Every page opens `/upgrade`, which shows why the update is
waiting. After an administrator signs in it also shows the server version, the
four steps with saved status, the last problem, the actions and what happens
next. A coordinator re-runs the read-only hold assessment every 30 seconds and
calls the ready exit once nothing holds the update. `GET /api/upgrade/status` is
the one new API path, for administrator access sessions only. See the
[design](uuidv7-upgrade-maintenance-view-design.md) and the
[program record](uuidv7-key-replacement-program-design.md).

## What shipped

| File | Change |
| --- | --- |
| `server/src/services/upgradeCoordinator.mjs` | New: 30 s single-flight re-check, ready request once, step model, unavailable `cancel` and `retry` hooks, status |
| `server/src/routes/upgrade.mjs` | New: `GET /api/upgrade/status`; administrator access session only, no API keys, `no-store`, 20 a minute |
| `server/src/config/rateLimits.mjs` | `upgradeStatusLimiterConfig` |
| `server/src/bootstrap/createUpgradeApp.mjs` | Optional `upgradeRouter` at `/api/upgrade`, before the fence |
| `server/src/bootstrap/upgradeRuntime.mjs` | Starts the coordinator before HTTP by default, mounts the route, stops the coordinator on signal or listen failure |
| `client/src/api/upgradeApi.js` | New: mode summary, status, one session refresh; no automatic retry or redirect |
| `client/src/utils/upgradeMaintenancePresentation.js` | New: reason copy, step, status, action and re-run wording |
| `client/src/views/UpgradeMaintenance.vue` | New: the upgrade page |
| `client/src/router/index.js` | `/upgrade` route; upgrade redirect after restore and before setup |
| `RELEASE_NOTES.md`, `docs/migrations.md`, `docs/api/system.md` | Operator note, the page and the 30 s check, the route |

## Decisions recorded

- **Cadence.** 30 s after the previous check settles, first check one interval
  after the start assessment. Each check is P0-6a's read-only assessment.
- **Ready request.** Only a successful check with no reason left calls it, once.
  A failed check, an unknown reason or a malformed result keeps the update held
  and reports `assessment_failed`.
- **Action routes omitted.** The status lists `cancel` and `retry` as
  unavailable with a reason. Each real action brings its own route and replay
  contract with the work it controls. Until then `/api/upgrade/*` paths other
  than status stay fenced.
- **Signed-in state from the status route.** 200, 401, 403 and 503
  `UPGRADE_SIGN_IN_UNAVAILABLE` decide the page state. The route gives the same
  answer as sign-in when no administrator exists, so setup status still
  discloses only the mode and the reason ids.
- **One session refresh.** On 401 the page tries one refresh, so an expired
  access token with a valid sign-in cookie does not look signed out.
- **Copy kept in two places, tested equal.** The client ships the reason copy
  so the signed-out page needs no server text. A server test compares it with
  `UPGRADE_HOLD_REASON_COPY`.
- **No browser test.** The restore page has none to mirror.

## UI copy

| State | Status line |
| --- | --- |
| Loading | Checking upgrade progress… |
| Signed out, sign-in available | Sign in as an administrator to see upgrade progress. (with a **Sign in** link) |
| Signed in, not an administrator | Your account cannot view upgrade progress. Sign in with an administrator account to see it. (with a **Sign in** link) |
| No administrator in the database | Sign-in is not available until the update is applied, because this database does not have an administrator account yet. This page refreshes on its own. |
| Administrator, held | The update is held. This page refreshes on its own. |
| Administrator, refresh failed | Progress could not be refreshed. The details below are the last received. This page keeps trying. |
| No answer before any status | Upgrade progress could not be loaded. This page keeps trying. |
| Ready | Nothing holds the update any more. Classifarr is applying it now. |
| Ready, then no answer | Classifarr is applying the update and restarting. This page continues when it is back. |
| No answer | Classifarr is not answering right now. This page keeps trying. |
| Mode ended | The update is no longer held. Opening Classifarr… |

Signed-in sections: "Why the update is waiting" (one line per reason),
"Steps" ("0 of 4 steps done. The steps this update needs run automatically once
nothing above holds it."; Prepare existing records, Back up the database,
Verify the backup, Apply the update), "Actions" (Cancel: "Nothing is running
that can be cancelled."; Retry: "Nothing has failed that can be retried.") and
"What happens next":

- `supervisor`: "When nothing holds the update any more, Classifarr applies it
  and then starts normally on its own. This page continues when Classifarr is
  back."
- `restart`: "When nothing holds the update any more, Classifarr stops so the
  update can continue at its next start. If your setup does not restart
  Classifarr automatically, start it again. This page continues when Classifarr
  is back."
- Check: "Classifarr checks again every 30 seconds. Last checked at …", or "The
  last check could not finish. The update stays held, and Classifarr checks
  again every 30 seconds."

## Spec corrections

- **The coordinator context needed more than P0-6a passed.** The assessment
  needs the schema environment, and the start result gives the first status
  before any scheduled check. `startCoordinator` now also receives
  `schemaEnvironment`, `assessment` and `assess`, and runs before HTTP so the
  route always has a coordinator.
- **The status route answers 503 without an administrator.** The spec listed
  only the session rules. Without it the signed-out page could not tell "sign
  in" from "sign-in is unavailable" without widening setup status.

## Ownership

No pinned file changed. `createUpgradeApp.mjs`, `upgradeRuntime.mjs` and
`rateLimits.mjs` have no entry, and the new modules run no SQL of their own.
`npm run inventory:ownership:check` passes with no change to
`ownershipReview.json`.

## Verification

Run on Windows with Node 24.18.1 on December 11, 2026.

- New and changed server unit suites:
  - `upgradeCoordinator.test.mjs` (11): 30 s cadence with the first check one
    interval after start; single-flight joining and re-arming; still held;
    cleared hold gives exactly one ready request and no further checks;
    assessment error, unknown reason and malformed result stay held and report;
    stop cancels the schedule and discards a late clear; status shape; the
    unavailable hooks; the start hook; invalid interval.
  - `upgradeRoute.test.mjs` (8): administrator access session, no session,
    viewer, refresh and scoped tokens, API key before any session check, query
    and method refusal, 503 without an administrator, 20 a minute counted
    before authentication, `no-store` on every answer.
  - `upgradeMaintenanceCopy.test.mjs` (1): the page's reason copy equals the
    server's, for exactly the closed set.
  - `createUpgradeApp.test.mjs` (+1) and `upgradeRuntime.test.mjs` (+2): status
    reachable with the router, every other `/api/upgrade` path and the rest of
    `/api` fenced; coordinator started before HTTP, context, route wiring, stop
    on signal and on listen failure; the import graph includes the new modules
    and still excludes normal runtime.
- Targeted unit set: 11 suites and 39,158 tests passed, including the P0-6a
  upgrade suites, `policyProductLanguageSurfaceScan`, `codeHealth` and
  `inventoryOwnershipGate`.
- Full server unit suite: 1,983 suites; 66,071 tests passed, one skipped. The
  only failure is the known `node24SecurityRuntime` "DNS rejects embedded NUL
  input" case.
- Integration `upgrade-maintenance-plumbing`, 9 tests (2 new): on a real
  database the route refuses no session (401) and API keys (403) with
  `no-store`, other upgrade paths stay fenced, and an external server
  "upgraded" while the process runs leads the real coordinator to exit 79 with
  the ledger untouched; a held fresh database answers 503
  `UPGRADE_SIGN_IN_UNAVAILABLE`.
- Client: full suite 497 files and 7,902 tests passed. New:
  `UpgradeMaintenance.test.js` (10), `api/upgradeApi.test.js` (3),
  `utils/upgradeMaintenancePresentation.test.js` (4); `router.test.js` +4
  (upgrade before setup and session, sign-in reachable, restore precedence,
  `/upgrade` outside the mode). Client lint, type check and build passed.
- Server lint, type check and both knip runs; `lint:docs`,
  `inventory:ownership:check`, `check-copyright`, `migration:check` and
  `git diff --check`, including the new files, all passed.
