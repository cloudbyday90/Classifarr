/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { getPolicyDecisionCandidateScore, policyDecisionLeaderIdentifier, policyDecisionLibraryIdentifier } from '../utils/policyDecisionAuthority.mjs';
import { normalizePolicyDecisionThresholds, parseFiniteThreshold } from '../utils/policyThresholds.mjs';
import { parseCanonicalDatabaseInt32Id } from './databaseIntegerValues.mjs';

/** Below this confidence nothing is placed without asking, whatever Settings or a policy says. */
export const AUTOMATIC_PLACEMENT_FLOOR = 70;

const READ_TIMEOUT_MS = 5000;

/** One policy per library and one active intent per policy, so there are never more rows than libraries asked for. */
const READ_THRESHOLDS_SQL = `SELECT policy.library_id, policy.auto_classify_threshold, policy.prompt_threshold,
    intent.review_behavior ->> 'auto_classify_threshold' AS intent_auto_classify_threshold,
    intent.review_behavior ->> 'prompt_threshold' AS intent_prompt_threshold, intent.intent_version,
    (SELECT setting_value FROM confidence_settings WHERE setting_key = 'policy_auto_classify_threshold') AS setting_value
  FROM library_policies policy LEFT JOIN policy_intents intent ON intent.policy_id = policy.id AND intent.active
  WHERE policy.library_id = ANY($1::integer[]) LIMIT $2`;

/** Nobody can tell whether a title is certain enough. It must be asked; no value may stand in for the missing one. */
export class AutomaticThresholdUnknown extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'AutomaticThresholdUnknown';
  }
}

async function readRows(db, ids) {
  let timer;
  const late = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('The answer took too long')), READ_TIMEOUT_MS);
  });
  try {
    const { rows } = await Promise.race([db.query(READ_THRESHOLDS_SQL, [ids, ids.length]), late]);
    return rows;
  } catch (error) {
    throw new AutomaticThresholdUnknown(`The thresholds for automatic placement could not be read: ${error.message}`, { cause: error });
  } finally { clearTimeout(timer); }
}

/** The threshold that the policy engine uses for a policy: the one saved with its active intent, else its own. */
function readPolicyThreshold(row) {
  const threshold = parseFiniteThreshold(row.intent_auto_classify_threshold) ?? parseFiniteThreshold(row.auto_classify_threshold);
  if (threshold === null) return null;
  return normalizePolicyDecisionThresholds({ auto_classify_threshold: threshold,
    prompt_threshold: parseFiniteThreshold(row.intent_prompt_threshold) ?? row.prompt_threshold }).autoClassifyThreshold;
}

/** The Auto-Classify Threshold of Settings, or null when it is missing or is not a percentage. */
function readSettingsThreshold(row) {
  const threshold = parseFiniteThreshold(row.setting_value);
  return threshold !== null && threshold >= 1 && threshold <= 100 ? threshold : null;
}

const readValidIds = libraryIds => [...new Set([...libraryIds].map(parseCanonicalDatabaseInt32Id))].filter(id => id !== null);

/** The higher of both, never below AUTOMATIC_PLACEMENT_FLOOR. */
const combineThresholds = (policy, settings) => Math.max(AUTOMATIC_PLACEMENT_FLOOR, policy, settings);

/**
 * The threshold for automatic placement of each library, with the two values it comes from: `settings` is the
 * Auto-Classify Threshold in Settings, `policy` the library policy's own threshold as the policy engine uses it, and
 * `automatic` the higher of both, never below AUTOMATIC_PLACEMENT_FLOOR.
 *
 * A library without a policy threshold that can be read has no entry. That means unknown, so a caller that decides
 * about a placement must ask then; readAutomaticThresholds throws instead.
 *
 * @param {{ query: Function }} db
 * @param {Iterable<number | string>} libraryIds
 * @returns {Promise<Map<number, { settings: number, policy: number, automatic: number }>>}
 * @throws {AutomaticThresholdUnknown} when the value of Settings is unknown or the database does not answer
 */
export async function readAutomaticThresholdDetails(db, libraryIds) {
  const ids = readValidIds(libraryIds);
  const details = new Map();
  if (ids.length === 0) return details;
  for (const row of await readRows(db, ids)) {
    const settings = readSettingsThreshold(row);
    if (settings === null) {
      throw new AutomaticThresholdUnknown('The Auto-Classify Threshold in Settings is missing or is not a percentage');
    }
    const policy = readPolicyThreshold(row);
    if (policy === null) continue;
    details.set(row.library_id, { settings, policy, automatic: combineThresholds(policy, settings) });
  }
  return details;
}

/**
 * The same values for showing and changing them, not for deciding about a placement: what is unknown is null here.
 * `confirmation` is the policy's lower threshold, which its own one cannot be below. `revision` is the version of the
 * active intent that a change must name, or null for a policy whose threshold is changed with the policy itself.
 *
 * @param {{ query: Function }} db
 * @param {Iterable<number | string>} libraryIds
 * @returns {Promise<Map<number, { policy: number | null, settings: number | null, automatic: number | null,
 *   confirmation: number | null, revision: number | null }>>}
 * @throws {AutomaticThresholdUnknown} when the database does not answer
 */
export async function readAutomaticThresholdOverview(db, libraryIds) {
  const ids = readValidIds(libraryIds);
  if (ids.length === 0) return new Map();
  return new Map((await readRows(db, ids)).map((row) => {
    const policy = readPolicyThreshold(row), settings = readSettingsThreshold(row);
    return [row.library_id, {
      policy, settings, automatic: policy === null || settings === null ? null : combineThresholds(policy, settings),
      confirmation: parseFiniteThreshold(row.intent_prompt_threshold) ?? parseFiniteThreshold(row.prompt_threshold),
      revision: row.intent_version ?? null,
    }];
  }));
}

/**
 * How certain a title must be to be placed in each of these libraries without asking.
 *
 * @param {{ query: Function }} db
 * @param {Iterable<number | string>} libraryIds
 * @returns {Promise<Map<number, number>>} an entry for every library
 * @throws {AutomaticThresholdUnknown} when the threshold of any of them is unknown
 */
export async function readAutomaticThresholds(db, libraryIds) {
  const requested = [...libraryIds];
  const details = await readAutomaticThresholdDetails(db, requested);
  return new Map(requested.map((value) => {
    const libraryId = parseCanonicalDatabaseInt32Id(value);
    const threshold = details.get(libraryId)?.automatic;
    if (threshold === undefined) throw new AutomaticThresholdUnknown('The policy of a library has no threshold for automatic placement');
    return [libraryId, threshold];
  }));
}

/**
 * The same for one library: the higher of the Auto-Classify Threshold in Settings and the policy's own threshold.
 *
 * @throws {AutomaticThresholdUnknown} when either is unknown
 */
export async function readAutomaticThreshold(db, libraryId) {
  const [threshold] = (await readAutomaticThresholds(db, [libraryId])).values();
  return threshold;
}

/**
 * The confidence in the library that was chosen. A second look can choose another library than the first, so the score
 * of the chosen library itself counts when it is lower. A library that was not scored has only the confidence of the
 * result, which speaks for it only when the policy evaluation leads with that library.
 */
function readChosenLibraryConfidence({ library, policyResult, confidence }) {
  if (!Number.isFinite(confidence)) return null;
  const score = getPolicyDecisionCandidateScore(policyResult, library);
  if (score !== null) return Math.min(confidence, score);
  const chosen = policyDecisionLibraryIdentifier(library);
  return chosen !== null && chosen === policyDecisionLeaderIdentifier(policyResult) ? confidence : null;
}

/** Whether a scored result is certain enough for its library to be placed without asking. Anything unknown is not. */
export function reachesAutomaticThreshold({ result, threshold }) {
  const confidence = readChosenLibraryConfidence(result);
  return confidence !== null && Number.isFinite(threshold) && confidence >= Math.max(AUTOMATIC_PLACEMENT_FLOOR, threshold);
}
