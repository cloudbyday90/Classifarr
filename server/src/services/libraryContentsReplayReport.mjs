/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { CONTENTS_FIELDS } from './libraryContentsProjection.mjs';
import { LIBRARY_CONTENTS_SCORE_VERSION, SIMILAR_TITLES_STATUS_IDS, SMALL_LIBRARY_ITEMS } from './libraryContentsScore.mjs';
import { SCORE_BANDS, countStrongMatches, readPairLevels, readReplayFindings } from './libraryContentsReplayCounts.mjs';
import { CONTENTS_SCORE_LEVELS, assessLibraryPair, findVerifiedLevel } from './libraryContentsStrength.mjs';

export const REPLAY_REPORT_VERSION = 'library_contents_self_check.v2';
/** 64 libraries make 2,016 pairs of about 115 bytes, and at most 256 of them have levels of about 250 bytes. */
export const REPLAY_REPORT_BYTES = 400_000;

const SOURCES = Object.freeze([...CONTENTS_FIELDS, 'similar_titles']);
/** What the current scoring uses for a live request and did not get here. The contents score beside it got no similar titles. */
const LEFT_OUT = Object.freeze(['similar_titles', 'learned_patterns', 'earlier_placements']);
const NOT_COMPARED_REASONS = Object.freeze(['no_rules', 'no_titles', 'not_available']);
const ANSWER_STATUSES = Object.freeze(['scored', 'none', 'not_readable']);
const ANSWER_KINDS = Object.freeze(['confirmation', 'correction']);

/** Rounded down, so that a value just below a limit never reads as reaching it. */
const roundDown = value => Math.floor(value * 1e4) / 1e4;

/** The mean of the libraries' own shares, so that a small library weighs as much as a large one. */
function averageShare(libraries) {
  const shares = Object.values(libraries).map(({ titles, right }) => right / titles);
  return shares.length === 0 ? null : roundDown(shares.reduce((sum, share) => sum + share, 0) / shares.length);
}

const describeLevels = ({ libraryId, levels, ...rest }) => {
  const { lowerBound, ...verified } = findVerifiedLevel(levels);
  return { libraryId, ...rest, levels, verified: { ...verified, lowerBound: roundDown(lowerBound) } };
};
const describePair = ({ libraryIds, titles, correct }) => {
  const { separable, lowerBound } = assessLibraryPair(titles.map((count, side) => ({ titles: count, correct: correct[side] })));
  return { libraryIds, titles, correct, separable, lowerBound: roundDown(lowerBound) };
};

/** What the descriptions were compared with. A request compared with another model would not get the tested scores. */
function describeRepresentation(value) {
  if (!value) return null;
  // As validateDescriptionRepresentation lists it, with the version of the description text first.
  const [, model, digest, dimensions] = value;
  return { model, digest, dimensions };
}

function describeCurrentScoring({ current }, policies) {
  let reason = null;
  if (current.failed || !policies) reason = 'not_available';
  else if (policies.length === 0) reason = 'no_rules';
  else if (current.titles === 0) reason = 'no_titles';
  if (reason) return { status: 'not_compared', reason };
  return {
    status: 'compared', reason: null, leftOut: LEFT_OUT, titles: current.titles,
    current: { right: current.right, averagePerLibrary: averageShare(current.libraries), withoutLibrary: current.withoutLibrary },
    contents: { right: current.contentsRight, averagePerLibrary: averageShare(current.contentsLibraries) },
  };
}

function describeAnswers({ answers }, readable) {
  const kinds = Object.fromEntries(ANSWER_KINDS.filter(kind => answers[kind]).map(kind => [kind, answers[kind]]));
  if (!readable) return { status: 'not_readable', kinds };
  return { status: Object.keys(kinds).length > 0 ? 'scored' : 'none', kinds };
}

/** Numbers, library IDs and the name of the description model only: no title, no description and no library name. */
export function buildReplayReport({ mediaType, libraryIds, titles, tested, sizes, descriptions, alternatives, counts, answersReadable, policies }) {
  const { libraries, pairs } = readReplayFindings(counts, libraryIds);
  return {
    version: REPLAY_REPORT_VERSION, formulaVersion: LIBRARY_CONTENTS_SCORE_VERSION, mediaType, libraryIds,
    titles: { total: titles.length, tested: tested.length, comparable: counts.common.titles },
    descriptions: { status: descriptions.status, titles: titles.filter(({ hashes }) => hashes.length > 0).length,
      prepared: descriptions.hashes.length, representation: describeRepresentation(descriptions.representation) },
    contents: { ...counts.common, averagePerLibrary: averageShare(counts.libraries) },
    strong: countStrongMatches(counts, libraryIds),
    categories: counts.categories,
    alternatives: Object.fromEntries(Object.entries(alternatives).map(([name, libraryId]) => [name, libraryId === null ? null
      : { libraryId, ...counts.baselines[name].common, averagePerLibrary: averageShare(counts.baselines[name].libraries) }])),
    currentScoring: describeCurrentScoring(counts, policies),
    operatorAnswers: describeAnswers(counts, answersReadable),
    bands: SCORE_BANDS.map((from, index) => ({ from, to: SCORE_BANDS[index + 1] ?? 100, ...counts.bands[from] ?? { titles: 0, right: 0 } })),
    libraries: libraries.map(({ libraryId, levels }) => describeLevels({ libraryId, titles: sizes.get(libraryId) ?? 0,
      small: (sizes.get(libraryId) ?? 0) < SMALL_LIBRARY_ITEMS,
      tested: counts.libraries[libraryId]?.titles ?? 0, right: counts.libraries[libraryId]?.right ?? 0, levels })),
    pairs: pairs.map(describePair),
    pairLevels: readPairLevels(counts, pairs),
    sources: SOURCES.map(source => ({ source, ...Object.fromEntries(['missing', 'failed', 'unusable']
      .map(state => [state, counts[state][source] ?? 0])) })),
  };
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasKeys = (value, keys) => isObject(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const isCount = value => Number.isSafeInteger(value) && value >= 0;
const isShare = value => value === null || (Number.isFinite(value) && value >= 0 && value <= 1);
/** `part` of `whole` titles. */
const isPart = (part, whole) => isCount(part) && isCount(whole) && part <= whole;
const isTally = (value, keys = []) => hasKeys(value, ['titles', 'right', ...keys]) && isPart(value.right, value.titles);
const isEach = (values, length, check) => Array.isArray(values) && values.length === length && values.every(check);
const sum = (values, field) => values.reduce((total, value) => total + value[field], 0);

const isLevels = levels => isEach(levels, CONTENTS_SCORE_LEVELS.length, (entry, index) => hasKeys(entry, ['level', 'titles', 'agreed']) &&
  entry.level === CONTENTS_SCORE_LEVELS[index] && isPart(entry.agreed, entry.titles));
const isRepresentation = value => value === null || (hasKeys(value, ['model', 'digest', 'dimensions']) && typeof value.model === 'string' &&
  value.model !== '' && /^[a-f0-9]{64}$/.test(value.digest) && isCount(value.dimensions) && value.dimensions > 0);

function isLibrary(value, libraryId) {
  return hasKeys(value, ['libraryId', 'titles', 'small', 'tested', 'right', 'levels', 'verified']) && value.libraryId === libraryId &&
    typeof value.small === 'boolean' && isPart(value.tested, value.titles) && isPart(value.right, value.tested) &&
    isLevels(value.levels);
}

function isPair(value, libraryIds) {
  return hasKeys(value, ['libraryIds', 'titles', 'correct', 'separable', 'lowerBound']) &&
    isEach(value.libraryIds, 2, id => libraryIds.includes(id)) && value.libraryIds[0] < value.libraryIds[1] &&
    isEach(value.titles, 2, isCount) && isEach(value.correct, 2, (count, side) => isPart(count, value.titles[side]));
}

/** Every title is counted in the levels of one pair at most. */
function isPairLevels(value, pairs, { tested, comparable }) {
  const known = new Set(pairs.map(({ libraryIds }) => libraryIds.join(':')));
  return Array.isArray(value) && value.every(entry => hasKeys(entry, ['libraryIds', 'titles', 'levels']) && isEach(entry.libraryIds, 2, isCount) &&
    known.has(entry.libraryIds.join(':')) && isLevels(entry.levels) && isPart(entry.titles, tested) && isPart(entry.levels[0].agreed, entry.titles)) &&
    new Set(value.map(({ libraryIds }) => libraryIds.join(':'))).size === value.length &&
    value.reduce((total, { levels }) => total + levels[0].titles, 0) <= comparable;
}

/** Every comparable title has a category here, or a reason in `sources` why it has none. */
function isCategories(value, { missing, failed, unusable }, comparable) {
  return isTally(value, ['rightWithout', 'gained', 'lost']) && value.titles === comparable - missing - failed - unusable &&
    isPart(value.rightWithout, value.titles) && isPart(value.gained, value.right) && isPart(value.lost, value.rightWithout) &&
    value.right - value.gained === value.rightWithout - value.lost && value.right + value.lost <= value.titles;
}

function isCurrentScoring(value) {
  if (hasKeys(value, ['status', 'reason'])) return value.status === 'not_compared' && NOT_COMPARED_REASONS.includes(value.reason);
  return hasKeys(value, ['status', 'reason', 'leftOut', 'titles', 'current', 'contents']) && value.status === 'compared' && value.reason === null &&
    isEach(value.leftOut, LEFT_OUT.length, (name, index) => name === LEFT_OUT[index]) &&
    hasKeys(value.current, ['right', 'averagePerLibrary', 'withoutLibrary']) && hasKeys(value.contents, ['right', 'averagePerLibrary']) &&
    [value.current.right, value.current.withoutLibrary, value.contents.right].every(count => isPart(count, value.titles)) &&
    [value.current, value.contents].every(({ averagePerLibrary }) => isShare(averagePerLibrary));
}

function isAnswers(value) {
  return hasKeys(value, ['status', 'kinds']) && ANSWER_STATUSES.includes(value.status) && isObject(value.kinds) &&
    Object.entries(value.kinds).every(([kind, choices]) => ANSWER_KINDS.includes(kind) && isObject(choices) &&
      Object.entries(choices).every(([name, tally]) => ['contents', 'largestLibrary', 'earlierAnswers'].includes(name) && isTally(tally)));
}

/**
 * A stored report, or null when it is not one. The verified levels and the answers per pair are worked out again
 * from the counts, so a changed rule applies to the reports that exist. `pairLevels` has only pairs that cannot be
 * told apart now; one that is missing there has no level.
 */
export function readReplayReport(value) {
  if (!hasKeys(value, ['version', 'formulaVersion', 'mediaType', 'libraryIds', 'titles', 'descriptions', 'contents', 'strong', 'categories',
    'alternatives', 'currentScoring', 'operatorAnswers', 'bands', 'libraries', 'pairs', 'pairLevels', 'sources']) || value.version !== REPLAY_REPORT_VERSION ||
    typeof value.formulaVersion !== 'string' || !['movie', 'tv'].includes(value.mediaType) ||
    !Array.isArray(value.libraryIds) || !value.libraryIds.every((id, index, ids) => Number.isInteger(id) && id > 0 && (index === 0 || ids[index - 1] < id)) ||
    Buffer.byteLength(JSON.stringify(value)) > REPLAY_REPORT_BYTES) return null;
  const { libraryIds, titles, descriptions, contents, strong, alternatives, bands, libraries, pairs, pairLevels, sources } = value;
  const valid = hasKeys(titles, ['total', 'tested', 'comparable']) && isPart(titles.tested, titles.total) && isPart(titles.comparable, titles.tested) &&
    hasKeys(descriptions, ['status', 'titles', 'prepared', 'representation']) && isPart(descriptions.titles, titles.total) &&
    isCount(descriptions.prepared) && isRepresentation(descriptions.representation) &&
    Object.values(SIMILAR_TITLES_STATUS_IDS).includes(descriptions.status) &&
    isTally(contents, ['averagePerLibrary']) && contents.titles === titles.comparable && isShare(contents.averagePerLibrary) &&
    isTally(strong) && strong.titles <= contents.titles &&
    hasKeys(alternatives, ['largestLibrary', 'earlierAnswers']) && Object.values(alternatives).every(entry => entry === null ||
      (isTally(entry, ['libraryId', 'averagePerLibrary']) && libraryIds.includes(entry.libraryId) && entry.titles === titles.comparable &&
        isShare(entry.averagePerLibrary))) &&
    isCurrentScoring(value.currentScoring) && isAnswers(value.operatorAnswers) &&
    isEach(bands, SCORE_BANDS.length, (band, index) => isTally(band, ['from', 'to']) && band.from === SCORE_BANDS[index] &&
      band.to === (SCORE_BANDS[index + 1] ?? 100)) && sum(bands, 'titles') === contents.titles && sum(bands, 'right') === contents.right &&
    isEach(libraries, libraryIds.length, (library, index) => isLibrary(library, libraryIds[index])) &&
    Array.isArray(pairs) && pairs.every(pair => isPair(pair, libraryIds)) &&
    new Set(pairs.map(pair => pair.libraryIds.join(':'))).size === pairs.length && isPairLevels(pairLevels, pairs, titles) &&
    isEach(sources, SOURCES.length, (entry, index) => hasKeys(entry, ['source', 'missing', 'failed', 'unusable']) &&
      entry.source === SOURCES[index] && [entry.missing, entry.failed, entry.unusable].every(count => isPart(count, titles.comparable))) &&
    isCategories(value.categories, sources[SOURCES.indexOf('category')], titles.comparable);
  if (!valid) return null;
  const described = pairs.map(describePair);
  const alike = new Set(described.filter(({ separable }) => !separable).map(({ libraryIds }) => libraryIds.join(':')));
  return { ...value, libraries: libraries.map(describeLevels), pairs: described,
    pairLevels: pairLevels.filter(({ libraryIds }) => alike.has(libraryIds.join(':'))) };
}
