/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { backgroundResourceAdmission } from './backgroundResourceAdmission.mjs';
import { CONTENTS_PLACEMENT_STATE_IDS } from './contentsPlacementState.mjs';
import { readContentsPlacementStates } from './contentsPlacementSwitch.mjs';
import { readLibraryContentsInventory, readLibraryContentsView } from './libraryContentsInventory.mjs';
import { toStrongMatchKnowledge } from './libraryContentsReplayCounts.mjs';
import { learnForRequestsInThread } from './libraryContentsRequestThreadClient.mjs';
import { readSelfCheckStatus } from './libraryContentsSelfCheckStatus.mjs';

const AFTER_START_MS = 10_000;
const CHECK_MS = 60_000;
const WHILE_BUSY_MS = 5_000;
const STATE_TIMEOUT_MS = 5_000;
/**
 * Nothing says that a year, a description, a category or a review changed, so everything is read again within ten
 * minutes. The next check would come after that.
 */
const REREAD_MS = 9 * 60_000;
/** Until then a refresh waits for a moment without queued requests and syncs. */
const OVERDUE_MS = 15 * 60_000;
/** Three times in a row it could not be read again. By then nobody knows what the libraries hold, so titles are asked. */
export const SNAPSHOT_MAXIMUM_AGE_MS = 30 * 60_000;

/** One row per media type. `marker` changes with the libraries, most of what they hold, their policies and their last test. */
export const CONTENTS_MODEL_STATE_SQL = `
  SELECT l.media_type, bool_or(l.contents_placement_enabled_at IS NOT NULL) AS enabled,
    jsonb_build_array(array_agg(ARRAY[l.id, coalesce(s.revision, 0)] ORDER BY l.id), max(p.changed_at),
      (SELECT c.evaluated_at FROM library_contents_self_checks c WHERE c.media_type = l.media_type))::text AS marker
  FROM libraries l
  LEFT JOIN library_profile_inventory_state s ON s.library_id = l.id
  LEFT JOIN (SELECT library_id, max(updated_at) AS changed_at FROM library_policies GROUP BY library_id) p ON p.library_id = l.id
  WHERE l.is_active = true GROUP BY l.media_type LIMIT 2
`;

/** The learner answers for a request. This one is in no library, so it gets what all such requests share. */
const ANY_TITLE = Object.freeze({ key: 'any-request', identity: {} });

/** Whether requests are compared for this library. The only library of its kind has no other to be compared with. */
export const usesContentsScore = ({ state, onlyOfItsKind }) => state === CONTENTS_PLACEMENT_STATE_IDS.IN_USE && !onlyOfItsKind;

const namesOf = ({ key, identity: { imdbId, tvdbId, sourceKey } = {} }) =>
  [key, sourceKey, imdbId && `imdb:${imdbId}`, tvdbId && `tvdb:${tvdbId}`].filter(Boolean);

/** What the search for similar titles and the check for a known title need. The titles' contents are not kept. */
function indexTitles(entries) {
  const names = new Set(entries.flatMap(namesOf));
  return {
    entries: entries.map(({ key, libraryId, descriptionHash }) => ({ key, libraryId, descriptionHash })),
    /** Whether a library holds this title, under any of its IDs. The same question that groupSameTitles answers. */
    holds: title => namesOf(title).some(name => names.has(name)),
  };
}

const readKnowledge = report => (report ? { ...toStrongMatchKnowledge(report), pairLevels: report.pairLevels }
  : { verifiedLevels: new Map(), separablePairs: new Map(), pairLevels: [] });

/**
 * Keeps ready in memory what the libraries hold, so that a request can be compared while it is being decided. It is
 * refreshed in the background, and only while a library receives titles by what the libraries hold: without one there
 * is no snapshot and no timer. The first request after that finds none and starts it.
 *
 * @param {{ database: { withTransaction: Function }, logger: object }} options
 */
export function createContentsModelSnapshots({ database, logger, admission = backgroundResourceAdmission,
  readInventory = readLibraryContentsInventory, learn = learnForRequestsInThread, readStates = readContentsPlacementStates,
  readStatus = readSelfCheckStatus }) {
  const stopping = new AbortController(), { signal } = stopping;
  const held = new Map();
  let timer = null, active = null, wokenDuringCheck = false, failing = false;

  const ageOf = mediaType => performance.now() - (held.get(mediaType)?.readAt ?? -Infinity);

  async function isUsed(mediaType) {
    const states = await readStates({ database, mediaType, enabledOnly: true, signal, logger });
    return [...states.values()].some(usesContentsScore);
  }

  function acquire(mediaType) {
    const permit = admission.tryAcquire('embedding');
    // A long queue would keep it from ever starting, and its requests are what the snapshot is for.
    return permit.allowed || ageOf(mediaType) < OVERDUE_MS ? permit : admission.tryAcquire('queue');
  }

  /** @returns {Promise<boolean>} false when there was no room for it now */
  async function refresh(mediaType, marker) {
    const permit = acquire(mediaType);
    if (!permit.allowed) return false;
    try {
      const readAt = performance.now();
      const { entries, revision, libraryIds, ratingCountry } = await readLibraryContentsView(database, client => readInventory(client, { mediaType, signal }));
      const { mediaTypes } = await readStatus(database, { signal });
      const before = held.get(mediaType)?.snapshot;
      let { profiles, titles } = before ?? {};
      if (before?.inventoryRevision !== revision) {
        ({ shared: profiles } = await learn({ mediaType, libraryIds, entries, titles: [ANY_TITLE], sharedKnown: false }, { signal }));
        titles = indexTitles(entries);
      }
      signal.throwIfAborted();
      const { report } = mediaTypes.find(entry => entry.mediaType === mediaType);
      held.set(mediaType, { readAt, marker, snapshot: Object.freeze({ mediaType, libraryIds, ratingCountry, inventoryRevision: revision,
        profiles, titles, knowledge: readKnowledge(report) }) });
      return true;
    } finally { permit.release(); }
  }

  /** @returns {Promise<number | null>} when to look again; null when no library is switched on */
  async function check() {
    const { rows } = await database.withTransaction(client => client.query(CONTENTS_MODEL_STATE_SQL), { signal, readOnly: true, timeoutMs: STATE_TIMEOUT_MS });
    const enabled = rows.filter(row => row.enabled), failures = [];
    for (const mediaType of held.keys()) if (!enabled.some(row => row.media_type === mediaType)) held.delete(mediaType);
    let next = enabled.length > 0 ? CHECK_MS : null;
    for (const { media_type: mediaType, marker } of enabled) {
      // One media type that cannot be read must not keep the other one from being refreshed.
      try {
        if (!await isUsed(mediaType)) held.delete(mediaType);
        else if ((held.get(mediaType)?.marker !== marker || ageOf(mediaType) >= REREAD_MS) && !await refresh(mediaType, marker)) next = WHILE_BUSY_MS;
      } catch (error) { failures.push(error); }
    }
    if (failures.length > 0) throw failures[0];
    return next;
  }

  function schedule(delayMs) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      wokenDuringCheck = false;
      active = check().then((next) => {
        failing = false;
        return next;
      }, (error) => {
        // Once for each outage, not once a minute.
        if (!failing && !signal.aborted) logger.warn('What the libraries hold could not be read for automatic placement; it will be tried again', { error: error.message });
        failing = true;
        return CHECK_MS;
      }).then((next) => {
        active = null;
        const delay = next ?? (wokenDuringCheck ? 0 : null);
        if (delay !== null && !signal.aborted) schedule(delay);
      });
    }, delayMs);
    timer.unref();
  }

  /** A request found no snapshot that fits. During an outage the next check stays where it is. */
  function wake() {
    if (active) wokenDuringCheck = true;
    else if (!signal.aborted && !(failing && timer)) schedule(0);
  }

  return {
    start() { schedule(AFTER_START_MS); },
    wake,
    /**
     * Never waits. Without a snapshot that is recent enough it asks for one and returns null.
     *
     * @returns {{ mediaType: string, libraryIds: number[], ratingCountry: string | null, inventoryRevision: string, profiles: object,
     *   titles: { entries: object[], holds: Function }, knowledge: { verifiedLevels: Map<number, number>,
     *   separablePairs: Map<string, boolean>, pairLevels: object[] } } | null}
     */
    take(mediaType) {
      if (ageOf(mediaType) < SNAPSHOT_MAXIMUM_AGE_MS) return held.get(mediaType).snapshot;
      wake();
      return null;
    },
    /** No more refreshes. What is ready now can be used until it is too old. */
    async stop() {
      stopping.abort(new Error('contents_snapshot_stopped'));
      clearTimeout(timer);
      timer = null;
      await active;
    },
  };
}
