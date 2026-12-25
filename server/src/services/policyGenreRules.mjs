/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { compareGenreTerm, GENRE_MATCH_IDS, matchedGenreIds, readItemGenres } from '../utils/tmdbGenres.mjs';

export const GENRE_REQUIREMENT_IDS = Object.freeze({
  MET: 'met',
  NOT_MET: 'not_met',
  /** Nothing rules the item out, but a genre the answer depends on could not be read or checked. */
  UNKNOWN: 'unknown',
  /** TMDB never gives any of these genres to this media type, so the rule says nothing about the item. */
  NOT_CHECKABLE: 'not_checkable',
  /** The answer rests on a name that is no known genre, such as a typo or a media server's own genre. */
  NOT_RECOGNIZED: 'not_recognized',
});

/** Reads the item's genres once and compares each configured name with them. */
export function createGenreMatcher(item) {
  const itemGenres = readItemGenres(item);
  return term => compareGenreTerm(term, itemGenres, item?.media_type);
}

/**
 * TMDB files TV science fiction only under "Sci-Fi & Fantasy", so a rule that
 * asks for one part of a combined TV genre is met by the combined genre.
 * Exclusions must not use this: the title may be the other part.
 */
export function isGenrePresent(match) {
  return match === GENRE_MATCH_IDS.MATCH || match === GENRE_MATCH_IDS.WIDER;
}

/** Compares a list of required genres with an item. */
export function checkGenreRequirement(terms, matchGenre, { all = false } = {}) {
  const matches = terms.map(matchGenre);
  if (matches.every(match => match === GENRE_MATCH_IDS.NOT_CHECKABLE)) return GENRE_REQUIREMENT_IDS.NOT_CHECKABLE;
  if (all ? matches.every(isGenrePresent) : matches.some(isGenrePresent)) return GENRE_REQUIREMENT_IDS.MET;

  const missing = matches.includes(GENRE_MATCH_IDS.NONE);
  const unrecognized = matches.includes(GENRE_MATCH_IDS.NOT_RECOGNIZED);
  // One missing genre settles a list that needs them all; any other list may still be met by an unread genre.
  if (all && missing) return GENRE_REQUIREMENT_IDS.NOT_MET;
  if (all) return unrecognized ? GENRE_REQUIREMENT_IDS.NOT_RECOGNIZED : GENRE_REQUIREMENT_IDS.UNKNOWN;
  if (matches.includes(GENRE_MATCH_IDS.UNKNOWN)) return GENRE_REQUIREMENT_IDS.UNKNOWN;
  return missing ? GENRE_REQUIREMENT_IDS.NOT_MET : GENRE_REQUIREMENT_IDS.NOT_RECOGNIZED;
}

const REQUIRED_OPERATORS = ['require_all', 'require_any', 'include'];
const configuredTerms = value => (Array.isArray(value) ? value : []);

/**
 * A rule that only fails to match because TMDB never gives the genres it asks
 * for to this kind of title. It must not rule a library out. Preferences and
 * names nobody recognises are not such a rule: the title just does not show
 * what the operator asked for.
 */
export function isUncheckableGenreRule(rule, item) {
  if (rule?.signal_type !== 'genres' || !rule.values || typeof rule.values !== 'object') return false;
  const matchGenre = createGenreMatcher(item);
  const results = REQUIRED_OPERATORS.filter(operator => configuredTerms(rule.values[operator]).length > 0)
    .map(operator => checkGenreRequirement(rule.values[operator], matchGenre, { all: operator === 'require_all' }));
  return results.includes(GENRE_REQUIREMENT_IDS.NOT_CHECKABLE) &&
    results.every(result => result === GENRE_REQUIREMENT_IDS.NOT_CHECKABLE || result === GENRE_REQUIREMENT_IDS.MET) &&
    !configuredTerms(rule.values.exclude).some(term => matchGenre(term) === GENRE_MATCH_IDS.MATCH);
}

/** Identifies what a matched genre rests on, so two spellings are not two pieces of evidence. */
export function genreEvidenceKeys(term, item) {
  const ids = matchedGenreIds(term, readItemGenres(item));
  return ids.length > 0 ? ids : [term];
}