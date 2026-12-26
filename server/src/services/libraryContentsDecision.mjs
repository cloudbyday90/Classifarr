/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { usesContentsScore } from './libraryContentsModelSnapshot.mjs';
import { projectRequest, readFailedLookups, scoreProjectedRequest } from './libraryContentsRequestScoring.mjs';
import { createSimilarTitlesFinder } from './libraryContentsSimilarTitles.mjs';
import { assessStrongMatch } from './libraryContentsStrength.mjs';
import { positiveDatabaseInteger } from './mediaIdentityValues.mjs';
import { createSchedulerTaskAdmission } from './schedulerTaskAdmission.mjs';

/** For everything: waiting for a turn and for a database connection, the local model, the search and the score. */
export const CONTENTS_DECISION_MS = 5000;
/** The same for a title from the queue. Nobody waits in front of a screen for it, so it need not be asked because others came first. */
export const QUEUED_CONTENTS_DECISION_MS = 30_000;
/** Longer than any deadline: it is the deadline of a decision that ends its wait for a turn. */
const LONGEST_TURN_WAIT_MS = 60_000;
/** Each holds one database connection and asks the local model, which works on one text at a time. */
const DECISIONS_AT_ONCE = 2;
/** The database gets this much longer, so that the deadline here always ends first and is what is reported. */
const DATABASE_MARGIN_MS = 50;
/** The database refuses a read that asks for more. */
const LONGEST_READ_MS = 15_000;
const MAXIMUM_LIBRARIES = 1000;

export const CONTENTS_DECISION_STATUS_IDS = Object.freeze({ STRONG: 'strong', WEAK: 'weak', UNAVAILABLE: 'unavailable' });
export const CONTENTS_UNAVAILABLE_IDS = Object.freeze({
  /** Nothing in memory answers for this request: none is ready, the libraries changed, or one of them holds the title already. */
  NO_SNAPSHOT: 'no_snapshot',
  DEADLINE: 'deadline',
  FAILED: 'failed',
  BUSY: 'busy',
});

/** The settings of the local model, without the address keys, and the libraries that are active at this moment. */
const READ_CURRENT_SQL = `SELECT
  (SELECT to_jsonb(config) FROM (SELECT rag_enabled, embedding_provider_mode, primary_provider, embedding_model, embedding_ollama_host,
    embedding_ollama_port, embedding_ollama_model, ollama_host, ollama_port FROM ai_provider_config WHERE id = 1 LIMIT 1) config) AS embedding_config,
  ARRAY(SELECT id FROM libraries WHERE is_active = true AND media_type = $1 ORDER BY id LIMIT ${MAXIMUM_LIBRARIES}) AS library_ids`;

class Unavailable extends Error {
  constructor(reason) { super(`contents_decision_${reason}`); this.reason = reason; }
}

/**
 * A queued request holds a permit of the shared admission while it is decided, and background work with the local
 * model never gets one beside it. So decisions take turns among themselves.
 */
const sharedTurns = createSchedulerTaskAdmission({ slots: DECISIONS_AT_ONCE, maxWaitMs: LONGEST_TURN_WAIT_MS });

/** The cause can contain what the request holds, so it is not kept. */
function readRequest(request, ratingCountry) {
  try { return projectRequest(request, ratingCountry); } catch { throw new Error('contents_request_unreadable'); }
}

const requireSnapshot = (fits) => { if (!fits) throw new Unavailable(CONTENTS_UNAVAILABLE_IDS.NO_SNAPSHOT); };

async function scoreRequest({ request, candidates, excluded, snapshot }, { turns, createFinder, readDatabase, signal, onTurn }) {
  const turn = await turns.acquire();
  if (!turn.admitted) throw new Unavailable(CONTENTS_UNAVAILABLE_IDS.BUSY);
  try {
    // A decision that gave up while it waited gives its turn to the next one at once.
    signal.throwIfAborted();
    onTurn();
    const { rows: [current] } = await readDatabase(client => client.query(READ_CURRENT_SQL, [request.mediaType]));
    requireSnapshot(String(current.library_ids) === String(snapshot.libraryIds));
    const { metadata, mediaType } = request;
    const projected = readRequest({ metadata, mediaType, tmdbId: positiveDatabaseInteger(metadata.tmdb_id), failed: readFailedLookups(metadata),
      candidates, excluded }, snapshot.ratingCountry);
    // The title would count as evidence for itself. Learning without it needs everything that the libraries hold.
    requireSnapshot(!snapshot.titles.holds(projected.title));
    const findSimilarTitles = createFinder({ inventory: snapshot.titles, embeddingConfig: current.embedding_config, readDatabase, signal });
    return await scoreProjectedRequest(projected, { libraryIds: snapshot.libraryIds, profiles: snapshot.profiles, sameTitleKeys: [], findSimilarTitles });
  } finally { turn.release(); }
}

/** The states were read for this request, the snapshot some time before. A threshold that nobody could read is never reached. */
function readLearned({ knowledge }, { states, candidates, thresholds }) {
  const verifiedLevels = new Map(knowledge.verifiedLevels);
  for (const [libraryId, { verifiedLevel }] of states) {
    if (verifiedLevel === null) verifiedLevels.delete(libraryId);
    else verifiedLevels.set(libraryId, verifiedLevel);
  }
  return { ...knowledge, verifiedLevels,
    automaticThresholds: new Map(candidates.map(({ libraryId }) => [libraryId, thresholds.get(libraryId) ?? Infinity])) };
}

/**
 * Runs `work` until it is done, the time is up or the caller gives up. What `work` does after that reaches nobody. It
 * says when it has its turn: when the time is up before that, others were in the way and nothing was slow.
 */
async function withinDeadline(work, { deadlineMs, signal }) {
  const started = performance.now(), stopping = new AbortController();
  let hasTurn = false;
  const late = () => new Unavailable(hasTurn ? CONTENTS_UNAVAILABLE_IDS.DEADLINE : CONTENTS_UNAVAILABLE_IDS.BUSY);
  const cancel = () => stopping.abort(signal.reason);
  const timer = setTimeout(() => stopping.abort(late()), deadlineMs);
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) cancel();
  try {
    const stopped = new Promise((_resolve, reject) => {
      stopping.signal.addEventListener('abort', () => reject(stopping.signal.reason), { once: true });
    });
    stopping.signal.throwIfAborted();
    const result = await Promise.race([work({ signal: stopping.signal, onTurn: () => { hasTurn = true; },
      remainingMs: () => deadlineMs - (performance.now() - started) }), stopped]);
    // A busy process can finish the work before its own timer gets a turn.
    if (performance.now() - started > deadlineMs) throw late();
    return result;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

/** Whether what the libraries hold can change where this request goes. */
export const isDecidedByContents = ({ candidates, states }) =>
  candidates.some(({ libraryId }) => states.has(libraryId) && usesContentsScore(states.get(libraryId)));

/**
 * Compares a request with what the libraries hold while it is being decided. It reads what the snapshot has ready and
 * never writes. Whatever goes wrong, the answer is 'unavailable' within the deadline, and then nothing may be placed
 * because of what the libraries hold. That includes a caller that gave up: it has to check its own signal afterwards.
 *
 * @param {object} input
 * @param {{ mediaType: 'movie' | 'tv', metadata: object }} input.request
 * @param {{ libraryId: number, declared: string | null }[]} input.candidates from readContentsCandidates, like `excluded`
 * @param {{ libraryId: number, reason: string }[]} [input.excluded]
 * @param {Map<number, object>} input.states from readContentsPlacementStates, at least of the libraries that are switched on
 * @param {object | null} input.snapshot from createContentsModelSnapshots
 * @param {Map<number, number>} input.thresholds the automatic threshold of each candidate; one without is never strong
 * @param {number} [input.deadlineMs] CONTENTS_DECISION_MS, or QUEUED_CONTENTS_DECISION_MS for a title from the queue
 * @param {AbortSignal} [input.signal]
 * @param {{ database: { withTransaction: Function }, logger: object }} dependencies
 * @returns {Promise<{ status: 'strong' | 'weak' | 'unavailable', libraryId: number | null, score: number, reasons: string[],
 *   unavailable: null | 'no_snapshot' | 'deadline' | 'failed' | 'busy', result: object | null, strength: object | null,
 *   knowledge: object | null, inventoryRevision: string | null, candidates: object[], excluded: object[] } | null>}
 *   null when no candidate is in use: nothing was read or asked. `result` is what the scoring in the background saves
 *   for the same request, `strength` is the answer of assessStrongMatch, and `knowledge` is what it was judged by, with the
 *   `pairLevels` that findPairLevel takes
 */
export async function decideFromContents({ request, candidates, excluded = [], states, snapshot, thresholds, deadlineMs = CONTENTS_DECISION_MS, signal },
  { database, logger, turns = sharedTurns, createFinder = createSimilarTitlesFinder }) {
  if (!isDecidedByContents({ candidates, states })) return null;
  const answer = { libraryId: null, score: 0, reasons: [], unavailable: null, result: null, strength: null, knowledge: null,
    inventoryRevision: null, candidates, excluded };
  try {
    requireSnapshot(snapshot && candidates.every(({ libraryId }) => snapshot.libraryIds.includes(libraryId)));
    const result = await withinDeadline(({ signal: working, remainingMs, onTurn }) => scoreRequest({ request, candidates, excluded, snapshot }, {
      turns, createFinder, signal: working, onTurn, readDatabase: callback => database.withTransaction(callback, { signal: working, readOnly: true,
        isolationLevel: 'repeatable_read', timeoutMs: Math.min(LONGEST_READ_MS, Math.max(1, Math.ceil(remainingMs())) + DATABASE_MARGIN_MS) }),
    }), { deadlineMs, signal });
    const knowledge = readLearned(snapshot, { states, candidates, thresholds }), strength = assessStrongMatch(result, knowledge);
    const { STRONG, WEAK } = CONTENTS_DECISION_STATUS_IDS;
    return { ...answer, status: strength.strong ? STRONG : WEAK, libraryId: strength.libraryId, score: strength.score, reasons: strength.reasons,
      result, strength, knowledge, inventoryRevision: snapshot.inventoryRevision };
  } catch (error) {
    const reason = error instanceof Unavailable ? error.reason : CONTENTS_UNAVAILABLE_IDS.FAILED;
    if (reason === CONTENTS_UNAVAILABLE_IDS.FAILED && !signal?.aborted) {
      logger.warn('A request could not be compared with what the libraries hold', { error: error.message });
    }
    return { ...answer, status: CONTENTS_DECISION_STATUS_IDS.UNAVAILABLE, unavailable: reason };
  }
}
