/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { ConflictError, NotFoundError } from '../utils/appError.mjs';
import { createLogger } from '../utils/logger.mjs';
import { AutomaticThresholdUnknown, readAutomaticThresholdDetails } from './automaticPlacementThreshold.mjs';
import { CONTENTS_PLACEMENT_STATE_IDS, describeContentsPlacement } from './contentsPlacementState.mjs';
import { parseCanonicalDatabaseInt32Id } from './databaseIntegerValues.mjs';
import { descriptionConfigDigest } from './inventoryDescriptionRepresentationCheckpoint.mjs';
import { toStrongMatchKnowledge } from './libraryContentsReplayCounts.mjs';
import { LIBRARY_CONTENTS_SCORE_VERSION } from './libraryContentsScore.mjs';
import { readSelfCheckStatus } from './libraryContentsSelfCheckStatus.mjs';
import { assessStrongMatch } from './libraryContentsStrength.mjs';
import { readTieRules } from './libraryTieRules.mjs';
import { resolveLocalStudyEmbeddingConfig } from './localStudyEmbeddingClient.mjs';
import { readContentsResult } from './placementQuestionReason.mjs';

const defaultLogger = createLogger('contentsPlacementSwitch');

const READ_TIMEOUT_MS = 5000;
const RECENT_DAYS = 30;
/** More than most installations have in that time. With more, the newest count. */
const RECENT_REQUESTS = 1000;
/** Far more than an installation has: at most 64 of one kind can be compared. */
const MAXIMUM_LIBRARIES = 1000;

const READ_LIBRARIES_SQL = `SELECT id, name, media_type, contents_placement_enabled_at, contents_placement_confirmed_version
  FROM libraries WHERE CASE WHEN $1::integer[] IS NULL THEN is_active AND ($2::text IS NULL OR media_type = $2) ELSE id = ANY($1) END
    AND ($3::boolean IS NOT TRUE OR contents_placement_enabled_at IS NOT NULL)
  ORDER BY lower(name), id LIMIT ${MAXIMUM_LIBRARIES}`;

/** The settings that a request's description is compared with, without the address keys and without the queue state. */
const READ_EMBEDDING_CONFIG_SQL = `SELECT rag_enabled, embedding_provider_mode, primary_provider, embedding_model,
    embedding_ollama_host, embedding_ollama_port, embedding_ollama_model, ollama_host, ollama_port
  FROM ai_provider_config WHERE id = 1 LIMIT 1`;
const READ_REPRESENTATION_SQL = `SELECT model_name AS model, model_digest AS digest, dimensions
  FROM inventory_description_representation_checkpoint WHERE singleton_id = 1 AND config_digest = $1 LIMIT 1`;

/** Of the last 30 days, scored with this version. The library in History is the one that the title is in now. */
const READ_RECENT_SQL = `SELECT s.media_type, s.status, s.score_version, s.result - ARRAY['similarTitles', 'unreadable'] AS result,
    CASE WHEN h.status IN ('awaiting_decision', 'pending_retry', 'failed') THEN NULL ELSE h.library_id END AS placed_library_id
  FROM classification_contents_scores s JOIN classification_history h ON h.id = s.classification_id
  WHERE s.status = 'scored' AND s.score_version = $1 AND s.decided_at > now() - $2::integer * INTERVAL '1 day'
  ORDER BY s.classification_id DESC LIMIT $3`;

function requireLibraryId(value) {
  const libraryId = parseCanonicalDatabaseInt32Id(value);
  if (libraryId === null) throw new TypeError('A valid library ID is required');
  return libraryId;
}

const inReadTransaction = (database, callback, signal = new AbortController().signal) => database.withTransaction(callback,
  { signal, readOnly: true, timeoutMs: READ_TIMEOUT_MS, isolationLevel: 'repeatable_read' });

/** What a request's description would be compared with now: null without a local model, undefined when it was not seen yet. */
async function readRepresentation(client) {
  const { rows: [config] } = await client.query(READ_EMBEDDING_CONFIG_SQL);
  let model;
  // As for a live request: without a local model there is nothing to compare, and nothing has failed.
  try { model = resolveLocalStudyEmbeddingConfig(config ?? {}); } catch { return null; }
  const { rows: [representation] } = await client.query(READ_REPRESENTATION_SQL, [descriptionConfigDigest(JSON.stringify(model))]);
  return representation;
}

/** Without a threshold in Settings no library has one. Not being able to read them is a failure and is passed on. */
async function readThresholds(client, libraryIds) {
  try { return await readAutomaticThresholdDetails(client, libraryIds); } catch (error) {
    if (error instanceof AutomaticThresholdUnknown && !error.cause) return new Map();
    throw error;
  }
}

/** Reads everything in the transaction of the caller, so that a change is based on what it was checked against. */
async function describeLibraries(client, { libraryIds = null, mediaType = null, enabledOnly = false }, readRules) {
  const { rows } = await client.query(READ_LIBRARIES_SQL, [libraryIds, mediaType, enabledOnly]);
  if (rows.length === 0) return [];
  const { checkedAt: now, mediaTypes } = await readSelfCheckStatus({ withTransaction: callback => callback(client) });
  const representation = await readRepresentation(client);
  const rules = await readRules(client);
  const thresholds = await readThresholds(client, rows.map(({ id }) => id));
  return rows.map(({ id, name, media_type: kind, contents_placement_enabled_at: enabledAt, contents_placement_confirmed_version: confirmedVersion }) => {
    const library = { id, name, mediaType: kind, enabledAt, confirmedVersion }, test = mediaTypes.find(entry => entry.mediaType === kind);
    return { library, report: test.report, names: new Map(test.libraries.map(entry => [entry.id, entry.name])),
      ...describeContentsPlacement({ library, test, rules, representation, threshold: thresholds.get(id) ?? null, now }) };
  });
}

const lastNoted = new Map();

/** One line when a library that is on stops or starts being used, not one for every request. */
function noteChange(logger, libraryId, { state, notInUse }) {
  const usage = notInUse ?? state, before = lastNoted.get(libraryId);
  if (usage === before) return;
  lastNoted.set(libraryId, usage);
  const isNews = state === CONTENTS_PLACEMENT_STATE_IDS.NOT_IN_USE ||
    (state === CONTENTS_PLACEMENT_STATE_IDS.IN_USE && before !== undefined && before !== CONTENTS_PLACEMENT_STATE_IDS.OFF);
  if (isNews) logger.info('Placement from library contents changed for a library', { libraryId, state, reason: notInUse });
}

async function readLibraries(database, selection, { readRules, logger, signal }) {
  const described = await inReadTransaction(database, client => describeLibraries(client, selection, readRules), signal);
  for (const { library, state } of described) noteChange(logger, library.id, state);
  return described;
}

/**
 * Whether libraries receive titles by what they hold, for the screen and for a decision alike. Worked out from what
 * was saved, with a few short reads; it never reads the inventory. Throws when it cannot be read in time: then
 * nobody knows, and a title must be asked.
 *
 * @param {object} options
 * @param {{ withTransaction: Function }} options.database
 * @param {(number | string)[]} [options.libraryIds] these libraries, also when they are switched off
 * @param {'movie' | 'tv'} [options.mediaType] without IDs: the active libraries of this kind; without both, all active ones
 * @param {boolean} [options.enabledOnly] only libraries that an administrator turned on; without any it is one short read
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<Map<number, { enabled: boolean, enabledAt: Date | null, state: 'off' | 'in_use' | 'not_in_use',
 *   notInUse: string | null, canEnable: boolean, cannotEnable: string | null, onlyOfItsKind: boolean, verifiedLevel: number | null,
 *   pair: { withLibraryId: number, verifiedLevel: number | null, rule: 'always' | 'by_request_quality', chosenLibraryId: number } | null,
 *   threshold: { settings: number, policy: number, automatic: number } | null, neededShare: number | null }>>}
 *   without an entry for a library that does not exist. `pair` is a rule for this library and one that cannot be told
 *   apart from it; `always` with another chosen library sends nothing here. Reasons are CONTENTS_PLACEMENT_REASON_IDS.
 */
export async function readContentsPlacementStates({ database, libraryIds, mediaType, enabledOnly = false, signal,
  readTieRules: readRules = readTieRules, logger = defaultLogger }) {
  const selection = { libraryIds: libraryIds && [...new Set(libraryIds.map(requireLibraryId))], mediaType, enabledOnly };
  const described = await readLibraries(database, selection, { readRules, logger, signal });
  return new Map(described.map(({ library, state }) => [library.id, state]));
}

/** The same for one library. Throws for one that does not exist. */
export async function readContentsPlacementState(libraryId, options) {
  const id = requireLibraryId(libraryId);
  const state = (await readContentsPlacementStates({ ...options, libraryIds: [id], mediaType: undefined, enabledOnly: false })).get(id);
  if (!state) throw new NotFoundError('Library not found');
  return state;
}

/** Only for a library that is judged by its own titles: a pair and a single library are not decided by its share alone. */
const hasOwnScore = ({ state, test }) => state.neededShare !== null && test?.withLibraryId === null;

/** How the requests of the last weeks that point to each library would have gone at the score that it needs now. */
function countRecent(rows, described) {
  const judged = new Map(described.filter(hasOwnScore).map(entry => [entry.library.id, { ...entry,
    learned: { ...toStrongMatchKnowledge(entry.report), automaticThresholds: new Map([[entry.library.id, entry.state.threshold.automatic]]) } }]));
  const counts = new Map();
  for (const { status, score_version: scoreVersion, result: saved, placed_library_id: placedId } of rows) {
    const result = readContentsResult({ status, scoreVersion, result: saved });
    const leaderId = result?.ranking[0]?.libraryId, leader = judged.get(leaderId);
    if (!leader) continue;
    const count = counts.get(leaderId) ?? { requests: 0, wouldPlace: 0, elsewhereThanPlaced: 0 };
    counts.set(leaderId, count);
    count.requests++;
    if (!assessStrongMatch(result, leader.learned).strong) continue;
    count.wouldPlace++;
    count.elsewhereThanPlaced += Number(placedId !== null && placedId !== leaderId);
  }
  return counts;
}

/** These counts only help to decide, so the rest is shown without them when they cannot be read. */
async function readRecent(database, described, logger) {
  if (!described.some(hasOwnScore)) return new Map();
  try {
    const { rows } = await inReadTransaction(database, client => client.query(READ_RECENT_SQL,
      [LIBRARY_CONTENTS_SCORE_VERSION, RECENT_DAYS, RECENT_REQUESTS]));
    return countRecent(rows, described);
  } catch (error) {
    logger.warn('Recent requests could not be counted for placement from library contents', { error: error.message });
    return new Map();
  }
}

function toEntry({ library: { id, name, mediaType }, names, state, notSeparableFrom, test }, recent) {
  const { enabled, enabledAt, state: usage, notInUse, canEnable, cannotEnable, onlyOfItsKind, pair } = state;
  return { libraryId: id, name, mediaType, enabled, enabledAt, state: usage, notInUse, canEnable, cannotEnable, onlyOfItsKind, pair, test,
    notSeparableFrom: notSeparableFrom.map(libraryId => ({ libraryId, name: names.get(libraryId) ?? null })), recent: recent.get(id) ?? null };
}

/**
 * What an administrator sees before using the switch: each library with its state, what its test found at the score
 * that it needs, and the requests of the last weeks. Counts only. All active libraries without `libraryIds`.
 */
export async function readContentsPlacementEntries(database, { libraryIds, readTieRules: readRules = readTieRules, logger = defaultLogger } = {}) {
  const described = await readLibraries(database, { libraryIds }, { readRules, logger });
  const recent = await readRecent(database, described, logger);
  return described.map(entry => toEntry(entry, recent));
}

/** Changes wait for each other, always in the same order, and see what the one before them saved. */
function changeLibraries(database, libraryIds, change) {
  return database.withTransaction(async (client) => {
    await client.query("SET LOCAL statement_timeout = '10s'; SET LOCAL lock_timeout = '5s'");
    const { rows } = await client.query('SELECT id FROM libraries WHERE id = ANY($1::integer[]) ORDER BY id FOR NO KEY UPDATE', [libraryIds]);
    return change(client, new Set(rows.map(({ id }) => id)));
  });
}

const writeAudit = (client, action, actorId, metadata) => client.query(
  'INSERT INTO audit_log (user_id, action, metadata) VALUES ($1, $2, $3::jsonb)', [actorId, action, JSON.stringify(metadata)]);

/** False when it is on already for the version of the score that runs now. */
async function turnOn(client, { library, state, test }, actorId) {
  if (library.enabledAt && library.confirmedVersion === LIBRARY_CONTENTS_SCORE_VERSION) return false;
  await client.query(`UPDATE libraries SET contents_placement_enabled_at = now(), contents_placement_confirmed_version = $2
    WHERE id = $1`, [library.id, LIBRARY_CONTENTS_SCORE_VERSION]);
  await writeAudit(client, 'contents_placement_enabled', actorId, {
    library_id: library.id, verifiedLevel: test?.verifiedLevel ?? null, threshold: state.threshold, neededShare: state.neededShare,
    testedTitles: test?.testedTitles ?? null, wouldPlace: test?.wouldPlace ?? null, wouldPlaceRight: test?.wouldPlaceRight ?? null,
    selfCheckFinishedAt: test?.finishedAt ?? null, scoreVersion: LIBRARY_CONTENTS_SCORE_VERSION, onlyOfItsKind: state.onlyOfItsKind,
  });
  return true;
}

/** Changing nothing must write nothing: an update without a change would count as a change of the library's settings. */
async function turnOff(client, libraryId, actorId) {
  const { rowCount } = await client.query(`UPDATE libraries SET contents_placement_enabled_at = NULL, contents_placement_confirmed_version = NULL
    WHERE id = $1 AND contents_placement_enabled_at IS NOT NULL`, [libraryId]);
  if (rowCount > 0) await writeAudit(client, 'contents_placement_disabled', actorId, { library_id: libraryId });
  return rowCount > 0;
}

/**
 * Turns placement from contents on or off for one library. Turning it on again after an update that changed the
 * scoring confirms the new test. Turning it off asks for nothing else, so it works in every state.
 *
 * @returns {Promise<{ changed: boolean, entry: object }>} the library as readContentsPlacementEntries gives it afterwards
 */
export async function setContentsPlacement(database, { libraryId, enabled, actorId, readTieRules: readRules = readTieRules, logger = defaultLogger }) {
  const id = requireLibraryId(libraryId);
  const changed = await changeLibraries(database, [id], async (client, found) => {
    if (!found.has(id)) throw new NotFoundError('Library not found');
    if (!enabled) return turnOff(client, id, actorId);
    const [described] = await describeLibraries(client, { libraryIds: [id] }, readRules);
    if (!described.state.canEnable) throw new ConflictError('library_not_passing', { reason: described.state.cannotEnable });
    return turnOn(client, described, actorId);
  });
  const [entry] = await readContentsPlacementEntries(database, { libraryIds: [id], readTieRules: readRules, logger });
  return { changed, entry };
}

/**
 * Turns placement from contents on for those of the listed libraries that can be turned on at this moment, and for no
 * others. One action: a library that passes later stays off.
 *
 * @returns {Promise<{ enabled: number[], skipped: { libraryId: number, reason: string }[], changed: number[] }>} `enabled`
 *   includes a listed library that was on already; `changed` does not
 */
export function enablePassingContentsPlacement(database, { libraryIds, actorId, readTieRules: readRules = readTieRules }) {
  const ids = [...new Set(libraryIds.map(requireLibraryId))];
  return changeLibraries(database, ids, async (client) => {
    const described = new Map((await describeLibraries(client, { libraryIds: ids }, readRules)).map(entry => [entry.library.id, entry]));
    const result = { enabled: [], skipped: [], changed: [] };
    for (const id of ids) {
      const entry = described.get(id);
      if (!entry?.state.canEnable) {
        result.skipped.push({ libraryId: id, reason: entry ? entry.state.cannotEnable : 'not_found' });
        continue;
      }
      if (await turnOn(client, entry, actorId)) result.changed.push(id);
      result.enabled.push(id);
    }
    return result;
  });
}
