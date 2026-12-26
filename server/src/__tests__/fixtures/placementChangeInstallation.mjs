/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createContentsEvaluationCollector } from '../../services/libraryContentsCandidates.mjs';
import { UNREVIEWED_PLACEMENTS_SQL, CORRECTED_AWAY_SQL, LIBRARY_CONTENTS_ITEMS_SQL } from '../../services/libraryContentsInventory.mjs';
import { CONTENTS_MODEL_STATE_SQL } from '../../services/libraryContentsModelSnapshot.mjs';
import { LIBRARY_CONTENTS_SCORE_VERSION } from '../../services/libraryContentsScore.mjs';
import { READ_SELF_CHECK_STATUS_SQL } from '../../services/libraryContentsSelfCheckStatus.mjs';
import { NEAREST_DESCRIPTIONS_SQL } from '../../services/libraryContentsSimilarTitles.mjs';
import { buildLibraryProfileObservation, observationDistribution } from '../../services/libraryProfileObservation.mjs';
import { US_MOVIE_RATINGS, US_TV_RATINGS } from '../../utils/ageRatings.mjs';
import { canonicalGenreName } from '../../utils/tmdbGenres.mjs';
import { GENERATED_SETUPS, createRandom, generateInstallation, toLibraryRow, toRequestMetadata } from './generatedInstallations.mjs';
import { createPolicy, scoreRequest } from './generatedPolicyScoring.mjs';
import { EMBEDDING_CONFIG, MODEL, describeTitle, hashDescription } from './libraryContentsDatabase.mjs';

/*
 * A generated installation as it is when requests arrive: what its libraries hold, the rules of their policies, titles
 * that nobody has yet, and a database that answers for all of it. Every request has a library that it belongs to,
 * because it was generated together with what the libraries hold.
 */

const REQUESTS = 300;
/** Titles that Classifarr knows something about already, each a few times: they need no score. */
const KNOWN_TITLES = 24;
export const REQUEST_KIND_IDS = Object.freeze({ NEW: 'new', HELD: 'held', REMEMBERED: 'remembered', ASSIGNED: 'assigned' });
/** The kinds of rules that an installation can have. */
export const RULE_KIND_IDS = Object.freeze({
  /** Policies from before the intent editor: most of them ask for the most frequent genres of their library. */
  PRESETS: 'presets',
  /** The operator declared what each library is for, with limits and with genres to avoid. */
  DECLARED: 'declared',
});
/** Every generated setup twice, with other titles and other rules: its name, the seed and the kind of rules. */
export const MEASURED_INSTALLATIONS = Object.freeze(Object.keys(GENERATED_SETUPS).flatMap(setup =>
  [[setup, 7, RULE_KIND_IDS.DECLARED], [setup, 19, RULE_KIND_IDS.PRESETS]]));

const SIMILAR_TITLES = 5, SIMILARITY_NEEDED = 0.70;
const PROMPT_THRESHOLD = 60;
const TEST_AGE_MS = 86_400_000;

// The libraries of the three new_*_per_library setups, which stop at a number of titles. What came after it is requested.
const SIX_LIBRARIES = [[0, 1], [2], [3], [4, 5], [6], [7]];
const generateLater = seed => generateInstallation({ seed, place: ({ kind }, random) => [random.chance(0.02)
  ? 1 + Math.floor(random.next() * SIX_LIBRARIES.length) : 1 + SIX_LIBRARIES.findIndex(kinds => kinds.includes(kind))] });

/** What the libraries hold, and as many other titles as are requested. */
function splitTitles(setup, seed) {
  const { titles } = GENERATED_SETUPS[setup](seed), random = createRandom(seed);
  const heldKeys = new Set(titles.map(({ key }) => key));
  const later = setup.startsWith('new_') ? generateLater(seed).titles.filter(({ key }) => !heldKeys.has(key)) : [];
  const requested = random.sample(later.length > 0 ? later : titles, REQUESTS);
  for (const { key } of requested) heldKeys.delete(key);
  return { held: titles.filter(({ key }) => heldKeys.has(key)), requested, random };
}

const purposeOf = genres => ({ intent_role: 'purpose', signal_type: 'genres', operator: 'require_any', values: { require_any: genres },
  semantics: 'identity', constraint_mode: 'advisory', source: 'operator_declared_intent' });

const countBy = (titles, read) => titles.map(read).filter(value => value !== null)
  .reduce((counts, value) => counts.set(value, (counts.get(value) ?? 0) + 1), new Map());

/** A library that holds only one language, one decade or one rating got it because its operator divides titles that way. */
function findDivision(titles, others) {
  const decades = countBy(titles, ({ year }) => Math.floor(year / 10) * 10), languages = countBy(titles, ({ language }) => language);
  const ratings = countBy(titles, ({ rating }) => rating?.code ?? null);
  if (others.length === 0) return null;
  if (languages.size === 1) return { signal_type: 'language', values: { require_any: [...languages.keys()] } };
  if (decades.size === 1) return { signal_type: 'release_year', values: { min: [...decades.keys()][0], max: [...decades.keys()][0] + 9 } };
  if (ratings.size === 1) return { signal_type: 'certifications', values: { mode: 'include', include: [...ratings.keys()] } };
  return null;
}

/** The lowest rating that lets nine in ten of the library's titles in. */
function findRatingLimit(titles, mediaType) {
  const rated = titles.filter(({ rating }) => rating), order = mediaType === 'movie' ? US_MOVIE_RATINGS : US_TV_RATINGS;
  const max = order.find(limit => rated.filter(({ rating }) => order.indexOf(rating.code) <= order.indexOf(limit)).length >= rated.length * 0.9);
  return max ? { signal_type: 'certifications', values: { mode: 'max', max } } : null;
}

/** The genre that is most frequent elsewhere and that this library hardly has. */
function findAvoidedGenre(titles, others) {
  const own = countBy(titles.flatMap(({ genres }) => genres), id => id), elsewhere = countBy(others.flatMap(({ genres }) => genres), id => id);
  const [found] = [...elsewhere].filter(([id]) => (own.get(id) ?? 0) < titles.length * 0.05).sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  return found ? canonicalGenreName(found[0]) : null;
}

function declareIntent({ id, index, genres, mediaType, titles, others }) {
  const division = findDivision(titles, others), limit = division ?? (index % 3 === 1 ? findRatingLimit(titles, mediaType) : null);
  const avoided = index % 3 === 2 ? findAvoidedGenre(titles, others) : null;
  return { policy_runtime_authority: { sourceId: 'native_intent', statusId: 'native_intent_active', validationOk: true },
    policy_intent_contract: { source: 'native_intent', policy_id: id, library_id: id, validation: { valid: true }, helpful_hints: [],
      purpose: [purposeOf(genres)], hard_limits: limit ? [limit] : [],
      avoid: avoided ? [{ signal_type: 'genres', operator: 'exclude', values: { exclude: [avoided] } }] : [],
      review_behavior: { combination_mode: 'best_match' } } };
}

/** What the policy engine knows about each library: its rules and its profile. */
function describeLibraries({ held, rules }) {
  const ids = [...new Set(held.flatMap(({ libraryIds }) => libraryIds))].sort((a, b) => a - b);
  return new Map(ids.map((id, index) => {
    const titles = held.filter(({ libraryIds }) => libraryIds.includes(id)), [{ mediaType }] = titles;
    const others = held.filter(title => title.mediaType === mediaType && !title.libraryIds.includes(id));
    const observation = buildLibraryProfileObservation(titles.map(title => toLibraryRow(title, id)));
    const genres = observation.traits.genres.entries.slice(0, 3).map(({ value }) => value);
    const presets = index % 3 < 2 ? { presets: [{ weight: 1, signals: { genres: { require_any: genres, weight: 1 } } }] } : {};
    return [id, { mediaType,
      policy: createPolicy(id, mediaType, rules === RULE_KIND_IDS.PRESETS ? presets : declareIntent({ id, index, genres, mediaType, titles, others })),
      profile: { rating_distribution: observationDistribution(observation, 'rating'), genre_distribution: observationDistribution(observation, 'genres'),
        keyword_distribution: observationDistribution(observation, 'keywords') } }];
  }));
}

const compare = (left, right) => left.reduce((sum, value, index) => sum + value * right[index], 0);

/** The most similar titles as the search of the current scoring returns them. */
function findSimilar(title, held) {
  if (!title.description) return [];
  return held.filter(({ description, mediaType }) => description && mediaType === title.mediaType)
    .map(({ key, libraryIds, description }) => ({ key, libraryIds, similarity: 0.5 + compare(description, title.description) / 2 }))
    .filter(({ similarity }) => similarity >= SIMILARITY_NEEDED).sort((a, b) => b.similarity - a.similarity)
    .flatMap(({ key, libraryIds, similarity }) => libraryIds.map(libraryId => ({ title: key, libraryId, libraryName: `Library ${libraryId}`, similarity,
      mediaType: title.mediaType, status: 'completed', method: 'source_library' })))
    .slice(0, SIMILAR_TITLES);
}

/** As the enrichment leaves it. A TV title now and then has no TVDB ID, so it could not be moved later. */
const describeRequest = title => ({ title: `Invented ${title.key}`, overview: describeTitle(title), ...toRequestMetadata(title),
  request: { quality: 'unknown' }, tvdb_id: title.mediaType === 'tv' && title.tmdbId % 10 !== 0 ? 50_000 + title.tmdbId : null });

/**
 * @param {string} setup one of GENERATED_SETUPS
 * @param {{ seed: number, rules: 'presets' | 'declared' }} options
 */
export function createChangeInstallation(setup, { seed, rules }) {
  const { held, requested, random } = splitTitles(setup, seed), libraries = describeLibraries({ held, rules });
  const { HELD, REMEMBERED, ASSIGNED, NEW } = REQUEST_KIND_IDS;
  const known = random.sample(held, KNOWN_TITLES).map((title, index) => ({ title, kind: [HELD, REMEMBERED, ASSIGNED][index % 3] }));
  const similar = new Map(requested.map(title => [title.key, findSimilar(title, held)]));

  /** The scores of each library for a title. Its threshold is only passed on with them, so they are worked out once. */
  const scores = new Map();
  const reuseScores = found => ({ evaluatePolicy: async ({ id, auto_classify_threshold: threshold }) => ({ ...found.get(id), auto_classify_threshold: threshold }) });

  /** What the policy engine answers, with the evaluation of each library behind it, for policies with this threshold. */
  async function evaluateTitle({ title, kind }, metadata, threshold) {
    const collector = createContentsEvaluationCollector(metadata), found = new Map(), [assignedId] = title.libraryIds;
    const policies = [...libraries.values()].map(({ policy }) => ({ ...policy, auto_classify_threshold: threshold, prompt_threshold: PROMPT_THRESHOLD }));
    const result = await scoreRequest({ metadata, policies, matches: similar.get(title.key) ?? [], profileOf: id => libraries.get(id).profile,
      checkAuthoritativeSignals: async () => (kind === ASSIGNED ? { library_id: assignedId, library_name: `Library ${assignedId}`, policy_id: assignedId,
        policy_name: `Rules ${assignedId}`, confidence: 100, method: 'authoritative_source_library' } : null),
      ...(scores.has(title.key) ? reuseScores(scores.get(title.key)) : {}),
      capturePolicyEvaluation: { start() {}, finish: value => collector.attachTo(value), record(evaluation) {
        found.set(evaluation.policy_id, evaluation);
        collector.record(policies.find(({ id }) => id === evaluation.policy_id), evaluation);
      } } });
    scores.set(title.key, found);
    return result;
  }

  /** Whether there is an AI provider makes no difference to it. */
  const evaluated = new Map();
  async function evaluate(request, metadata, threshold) {
    const name = [request.title.key, request.kind, threshold].join();
    if (!evaluated.has(name)) evaluated.set(name, await evaluateTitle(request, metadata, threshold));
    return { ...evaluated.get(name) };
  }
  return { setup, seed, rules, held, evaluate, describeRequest,
    libraries: [...libraries].map(([id, { mediaType }]) => ({ id, name: `Library ${id}`, media_type: mediaType, is_active: true, priority: 0 })),
    requests: [...requested.map(title => ({ title, kind: NEW })), ...known] };
}

/** The rows of an inventory as the database gives them, for one library after another. */
function toInventoryRows(held) {
  const rows = held.flatMap(title => title.libraryIds.map(libraryId => ({ ...toLibraryRow(title, libraryId), imdb_id: null, tvdb_id: null,
    media_server_id: 1, external_id: `${title.key}:${libraryId}`, title: `Invented ${title.key}`, overview: describeTitle(title) })));
  return rows.map((row, index) => ({ ...row, position: index + 1 }));
}

/**
 * The database of an installation. `state` can be changed between two requests, as an operator changes a setting.
 *
 * @param {object} installation from createChangeInstallation
 * @param {object} state
 * @param {number} state.policy the threshold of every policy
 * @param {string | null} state.settings the Auto-Classify Threshold in Settings
 * @param {boolean} state.hasAiProvider
 * @param {boolean} state.asksAlways "Ask me before every placement"
 * @param {Set<number>} state.paused the libraries whose automatic placement is paused
 * @param {Set<number>} state.switchedOn the libraries that an administrator turned on
 * @param {Map<string, object>} state.reports the last test of each media type, as it is saved
 * @param {object[]} state.tieRules the rows of the rules for two libraries with the same contents
 */
export function createInstallationDatabase({ held, libraries }, state) {
  const vectors = new Map(held.filter(({ description }) => description).map(title => [hashDescription(describeTitle(title)), title.description]));
  const inventory = toInventoryRows(held), now = new Date('2026-12-20T12:00:00Z'), tested = new Date(now - TEST_AGE_MS);
  const row = library => ({ ...library, contents_placement_enabled_at: state.switchedOn.has(library.id) ? tested : null,
    contents_placement_confirmed_version: state.switchedOn.has(library.id) ? LIBRARY_CONTENTS_SCORE_VERSION : null });
  const ofKind = mediaType => libraries.filter(library => library.media_type === mediaType);
  const kinds = [...new Set(libraries.map(({ media_type: mediaType }) => mediaType))];

  function findNearest([, , , , hashes, vector]) {
    const query = JSON.parse(vector);
    const found = hashes.filter(hash => vectors.has(hash)).map(hash => ({ hash, similarity: compare(vectors.get(hash), query) }));
    return found.sort((a, b) => b.similarity - a.similarity || (a.hash < b.hash ? -1 : 1)).slice(0, 25).map(entry => ({ ...entry, compared: found.length }));
  }
  const selectLibraries = ([ids, mediaType, enabledOnly]) => libraries.map(row).filter(({ id, media_type: kind, contents_placement_enabled_at: enabledAt }) =>
    (ids ? ids.includes(id) : !mediaType || kind === mediaType) && (!enabledOnly || enabledAt !== null));
  const describeTest = mediaType => ({ media_type: mediaType, status: 'complete', status_at: tested, reason_code: null, formula_version: LIBRARY_CONTENTS_SCORE_VERSION,
    library_ids: ofKind(mediaType).map(({ id }) => id), report: state.reports.get(mediaType), evaluated_at: tested, checked_at: tested, heartbeat_at: tested,
    next_check_at: now, tested: null, total: null });

  const exact = new Map([
    [NEAREST_DESCRIPTIONS_SQL, findNearest],
    [READ_SELF_CHECK_STATUS_SQL, () => [...state.reports.keys()].map(describeTest)],
    [CONTENTS_MODEL_STATE_SQL, () => kinds.map(mediaType => ({ media_type: mediaType, marker: mediaType,
      enabled: ofKind(mediaType).some(({ id }) => state.switchedOn.has(id)) }))],
    [LIBRARY_CONTENTS_ITEMS_SQL, ([position, limit, libraryId]) => inventory.filter(item => item.library_id === libraryId && item.position > position).slice(0, limit)],
    [UNREVIEWED_PLACEMENTS_SQL, () => []], [CORRECTED_AWAY_SQL, () => []],
  ]);
  const partly = [
    ['automatic_placement_resumed_at', ([id]) => [{ placements: 20, corrected: state.paused.has(id) ? 3 : 0, resumed_at: null }]],
    ['FROM library_policies policy', ([ids]) => ids.map(id => ({ library_id: id, auto_classify_threshold: state.policy,
      prompt_threshold: PROMPT_THRESHOLD, setting_value: state.settings }))],
    ["setting_key = 'policy_auto_classify_threshold'", () => [{ setting_value: state.settings }]],
    ['AS embedding_config', ([mediaType]) => [{ embedding_config: EMBEDDING_CONFIG, library_ids: ofKind(mediaType).map(({ id }) => id) }]],
    ['ollama_fallback_enabled', () => [{ primary_provider: state.hasAiProvider ? 'openai' : 'none', ollama_fallback_enabled: false }]],
    ['FROM ai_provider_config', () => [EMBEDDING_CONFIG]],
    ['FROM inventory_description_representation_checkpoint', () => [{ model: MODEL.model, digest: MODEL.digest, dimensions: held.find(({ description }) => description).description.length }]],
    ['FROM inventory_description_vector_cache', () => []],
    ['contents_placement_confirmed_version', selectLibraries],
    ['SELECT id, name, media_type FROM libraries', () => libraries],
    ['SELECT id FROM libraries WHERE is_active = true AND media_type', ([mediaType]) => ofKind(mediaType)],
    ['SELECT * FROM libraries WHERE media_type', ([mediaType]) => ofKind(mediaType).map(row)],
    ['FROM library_tie_rules', () => state.tieRules],
    ['SELECT DISTINCT msi.library_id FROM media_server_items', ([tmdbId, mediaType]) => (held.find(title =>
      title.tmdbId === tmdbId && title.mediaType === mediaType)?.libraryIds ?? []).map(id => ({ library_id: id }))],
    ["key = 'require_all_confirmations'", () => [{ value: String(state.asksAlways) }]],
    ['SELECT value FROM settings', () => []],
    ['SELECT now()', () => [{ now }]],
    ['SET ', () => []],
  ];
  const query = async (sql, values = []) => {
    const answer = exact.get(sql) ?? partly.find(([part]) => sql.includes(part))?.[1];
    if (!answer) throw new Error(`A placement does not depend on this: ${sql}`);
    return { rows: answer(values) };
  };
  return { query, withTransaction: async callback => callback({ query }) };
}
