/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

export const DEFAULT_RATING_COUNTRY = 'US';

export const AGE_BAND_IDS = Object.freeze({
  /** Suitable for children under 8. */
  CHILD: 'child',
  /** Suitable from 8 to 11. */
  GENERAL: 'general',
  /** Suitable from 12 to 15. */
  TEEN: 'teen',
  /** Suitable from 16, 17 or 18. */
  MATURE: 'mature',
  UNKNOWN: 'unknown',
});

export const RATING_COMPARISON_IDS = Object.freeze({
  MATCH: 'match',
  NONE: 'none',
  WITHIN: 'within',
  ABOVE: 'above',
  UNKNOWN: 'unknown',
});

/** Lowest to highest, as the US bodies publish them. */
export const US_MOVIE_RATINGS = Object.freeze(['G', 'PG', 'PG-13', 'R', 'NC-17']);
export const US_TV_RATINGS = Object.freeze(['TV-Y', 'TV-Y7', 'TV-G', 'TV-PG', 'TV-14', 'TV-MA']);

// Parental guidance usually names no age. Britain and Ireland publish it as "from about 8".
const GUIDANCE = 8;

const US_RATING_AGES = Object.freeze({
  G: 0, PG: GUIDANCE, 'PG-13': 13, R: 17, 'NC-17': 18,
  'TV-Y': 0, 'TV-Y7': 7, 'TV-G': 0, 'TV-PG': GUIDANCE, 'TV-14': 14, 'TV-MA': 17,
});

/**
 * Lowest suitable age per certificate, by ISO 3166-1 country. A plain number
 * ("12", "12+", "-12") is always that age and is not listed. A certificate
 * whose published meaning gives no age is left out, so it reads as unknown.
 *
 * Sources: https://developer.themoviedb.org/reference/certification-movie-list,
 * https://developer.themoviedb.org/reference/certifications-tv-list, and the
 * comparison tables of the film and television rating systems on Wikipedia.
 */
const RATING_AGES = Object.freeze({
  AR: { ATP: 0, 'SAM 13': 13, 'SAM 16': 16, 'SAM 18': 18, C: 18 },
  AU: { P: 0, C: 5, G: 0, PG: GUIDANCE, M: 15, 'MA 15+': 15, 'AV 15+': 15, 'R 18+': 18, 'X 18+': 18 },
  BG: { A: 0, B: 0, C: 12, D: 16, X: 18 },
  BR: { L: 0, AL: 0 },
  CA: { C: 0, C8: 8, G: 0, PG: GUIDANCE, '14A': 14, '18A': 18, R: 18, A: 18 },
  CH: {},
  DE: {},
  DK: { A: 0 },
  ES: { A: 0, Ai: 0, ERI: 0, TP: 0, '7i': 7, X: 18 },
  FI: { S: 0, 'K-7': 7, 'K-12': 12, 'K-16': 16, 'K-18': 18, K7: 7, K12: 12, K16: 16, K18: 18 },
  FR: { TP: 0, T: 0, U: 0 },
  GB: { U: 0, Uc: 0, PG: GUIDANCE, '12A': 12, R18: 18 },
  GR: { K: 0, K12: 13, K18: 18 },
  HK: { I: 0, III: 18 },
  HU: { KN: 0, X: 18 },
  ID: { SU: 0, P: 0, A: 7, R: 13, D: 18 },
  IE: { G: 0, PG: GUIDANCE, '12A': 12, '15A': 15 },
  IL: { All: 0, G: 0 },
  IN: { U: 0, UA: 12, 'U/A': 12, 'UA 7+': 7, 'UA 13+': 13, 'UA 16+': 16, 'U/A 7+': 7, 'U/A 13+': 13, 'U/A 16+': 16, A: 18 },
  IT: { T: 0, BA: GUIDANCE, VM12: 12, VM14: 14, VM18: 18 },
  JP: { G: 0, PG12: 12, 'PG-12': 12, 'R15+': 15, 'R18+': 18 },
  KR: { All: 0, 'Restricted Screening': 19 },
  LT: { V: 0, 'N-7': 7, 'N-13': 13, 'N-14': 14, 'N-16': 16, 'N-18': 18, S: 18 },
  LU: {},
  LV: {},
  MX: { AA: 0, A: 0, B: 12, 'B-15': 15, B15: 15, C: 18, D: 18 },
  MY: { U: 0, P13: 13, '18SG': 18, '18SX': 18, '18PA': 18, '18PL': 18 },
  NL: { AL: 0 },
  NO: { A: 0 },
  NZ: { G: 0, PG: GUIDANCE, M: 16, R13: 13, RP13: 13, R15: 15, R16: 16, RP16: 16, R18: 18, RP18: 18 },
  PH: { G: 0, 'R-13': 13, 'R-16': 16, 'R-18': 18 },
  PL: { BO: 0 },
  PR: US_RATING_AGES,
  PT: {
    Públicos: 0, T: 0, 'M/3': 3, 'M/6': 6, 'M/12': 12, 'M/14': 14, 'M/16': 16, 'M/18': 18, '10AP': 10, '12AP': 12,
  },
  RU: {},
  SE: { Btl: 0, 'Från 7 år': 7, 'Från 11 år': 11, 'Från 15 år': 15 },
  SG: { G: 0, PG: GUIDANCE, PG13: 13, NC16: 16, M18: 18, R21: 21 },
  SK: { U: 0 },
  TH: { G: 0, ท: 0, 'น 13+': 13, 'น 15+': 15, 'น 18+': 18, 'ฉ 20-': 20 },
  TR: { 'Genel İzleyici Kitlesi': 0, 'Genel İzleyici': 0, '6A': 6, '10A': 10, '13A': 13 },
  TW: {},
  US: { ...US_RATING_AGES, 'TV-Y7-FV': 7 },
  VI: US_RATING_AGES,
  ZA: { A: 0, All: 0, PG: GUIDANCE, '7-9PG': 7, '10-12PG': 10, X18: 18 },
});

/** Rating bodies that media servers write in front of the certificate. */
const BODY_COUNTRIES = Object.freeze({ FSK: 'DE', BBFC: 'GB', JIF: 'CH' });
const COUNTRY_ALIASES = Object.freeze({ UK: 'GB' });
const UNRATED = new Set(['NR', 'UR', 'N/A', 'NOTRATED', 'UNRATED']);
const MAX_CERTIFICATE_LENGTH = 40;
const HIGHEST_AGE = 21;

const US_MOVIE_SYSTEM = 'US movie';
const US_TV_SYSTEM = 'US tv';
const US_SYSTEM_RATINGS = Object.freeze({ [US_MOVIE_SYSTEM]: US_MOVIE_RATINGS, [US_TV_SYSTEM]: US_TV_RATINGS });

/** Case, accents and spacing do not distinguish certificates; punctuation does. */
function certificateKey(value) {
  if (typeof value !== 'string' || value.length > MAX_CERTIFICATE_LENGTH) return '';
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toUpperCase().replace(/\s+/g, '');
}

const agesByCountry = new Map(Object.entries(RATING_AGES).map(([country, ages]) => [country,
  new Map(Object.entries(ages).map(([certificate, age]) => [certificateKey(certificate), age]))]));

export function listRatingCountries() {
  return [...agesByCountry.keys()].sort();
}

/** Null means Classifarr has no rating table for that country. */
export function normalizeRatingCountry(value) {
  if (typeof value !== 'string') return null;
  const code = value.trim().toUpperCase();
  const country = COUNTRY_ALIASES[code] ?? code;
  return agesByCountry.has(country) ? country : null;
}

function bandForAge(age) {
  if (age === null) return AGE_BAND_IDS.UNKNOWN;
  if (age < 8) return AGE_BAND_IDS.CHILD;
  if (age < 12) return AGE_BAND_IDS.GENERAL;
  return age < 16 ? AGE_BAND_IDS.TEEN : AGE_BAND_IDS.MATURE;
}

function usSystem(code) {
  if (US_MOVIE_RATINGS.includes(code)) return US_MOVIE_SYSTEM;
  return US_TV_RATINGS.includes(code) ? US_TV_SYSTEM : null;
}

function buildRating(key, country, age) {
  const code = country === 'US' && key === 'TV-Y7-FV' ? 'TV-Y7' : key;
  return { code, country, age, band: bandForAge(age), system: country === 'US' ? usSystem(code) : country };
}

function numericAge(key) {
  const match = /^[+-]?(\d{1,2})[+-]?$/.exec(key);
  const age = match ? Number(match[1]) : null;
  return age !== null && age <= HIGHEST_AGE ? age : null;
}

/** "de/16", "DE-16" and "FSK 16" all carry their own country. */
function splitCountry(key) {
  const prefixed = /^([A-Z]{2})[/:_-](.+)$/.exec(key);
  const country = prefixed && normalizeRatingCountry(prefixed[1]);
  if (country) return { country, key: prefixed[2] };

  const body = Object.keys(BODY_COUNTRIES).find(name => key.startsWith(name));
  return body ? { country: BODY_COUNTRIES[body], key: key.slice(body.length).replace(/^[-:]/, '') } : null;
}

/**
 * Read one certificate. Without a country, US certificates come first, then
 * plain ages, then a certificate on whose age every listed country agrees.
 * Anything else is unknown: age null and band "unknown".
 */
export function readAgeRating(certificate, country = null) {
  const wholeKey = certificateKey(certificate);
  const own = splitCountry(wholeKey);
  const key = own?.key ?? wholeKey;
  const knownCountry = own?.country ?? normalizeRatingCountry(country);
  if (!key || UNRATED.has(key)) return buildRating(key, knownCountry, null);

  if (knownCountry) {
    return buildRating(key, knownCountry, agesByCountry.get(knownCountry).get(key) ?? numericAge(key));
  }

  const usAge = agesByCountry.get('US').get(key);
  if (usAge !== undefined) return buildRating(key, 'US', usAge);
  const plainAge = numericAge(key);
  if (plainAge !== null) return buildRating(key, null, plainAge);
  const ages = new Set([...agesByCountry.values()].filter(table => table.has(key)).map(table => table.get(key)));
  return buildRating(key, null, ages.size === 1 ? [...ages][0] : null);
}

export function certificateAgeBand(certificate, country = null) {
  return readAgeRating(certificate, country).band;
}

/** A rule rarely names a country, so an ambiguous one is read in the item's own system. */
function readRuleRating(certificate, itemCountry) {
  const rating = readAgeRating(certificate);
  return rating.age === null && itemCountry ? readAgeRating(certificate, itemCountry) : rating;
}

function sharesScale(left, right) {
  return (left.system !== null && left.system === right.system) ||
    (numericAge(left.code) !== null && numericAge(right.code) !== null);
}

/** Is the item's rating at or below the highest rating a rule allows? */
export function compareRatingToLimit(item, limit) {
  const rating = readAgeRating(item?.certification, item?.certification_country);
  const highest = readRuleRating(limit, rating.country);
  if (rating.age === null || highest.age === null) return RATING_COMPARISON_IDS.UNKNOWN;

  const order = US_SYSTEM_RATINGS[highest.system];
  if (order && rating.system === highest.system) {
    return order.indexOf(rating.code) <= order.indexOf(highest.code)
      ? RATING_COMPARISON_IDS.WITHIN : RATING_COMPARISON_IDS.ABOVE;
  }
  // The top rating of a system allows everything that system covers.
  if (rating.age <= highest.age || order?.at(-1) === highest.code) return RATING_COMPARISON_IDS.WITHIN;
  // Different systems draw their lines at slightly different ages, so only a
  // whole age band apart is certain.
  return sharesScale(rating, highest) || rating.band !== highest.band
    ? RATING_COMPARISON_IDS.ABOVE : RATING_COMPARISON_IDS.UNKNOWN;
}

/** The US ratings a foreign certificate can stand for: its own age band, plus the next rating up. */
function equivalentUsRatings(rating, ratings) {
  const above = ratings.map(code => US_RATING_AGES[code]).filter(age => age >= rating.age);
  const nextAge = above.length > 0 ? Math.min(...above) : null;
  return ratings.filter((code) => {
    const age = US_RATING_AGES[code];
    return age === nextAge || (age <= rating.age && bandForAge(age) === rating.band);
  });
}

/** Is the item's rating the one that this entry names? The answer holds for this entry only. */
function matchListedRating(rating, entry, listedUsRatings) {
  if (entry.age === null) return RATING_COMPARISON_IDS.UNKNOWN;

  const usRatings = US_SYSTEM_RATINGS[entry.system];
  if (usRatings && rating.system === entry.system) {
    return entry.code === rating.code ? RATING_COMPARISON_IDS.MATCH : RATING_COMPARISON_IDS.NONE;
  }
  if (usRatings) {
    const equivalents = equivalentUsRatings(rating, usRatings);
    if (!equivalents.includes(entry.code)) return RATING_COMPARISON_IDS.NONE;
    return equivalents.every(code => listedUsRatings.has(code))
      ? RATING_COMPARISON_IDS.MATCH : RATING_COMPARISON_IDS.UNKNOWN;
  }

  if (entry.age === rating.age) return RATING_COMPARISON_IDS.MATCH;
  return entry.band === rating.band && !sharesScale(entry, rating)
    ? RATING_COMPARISON_IDS.UNKNOWN : RATING_COMPARISON_IDS.NONE;
}

/**
 * A list that names both US systems speaks to films and series separately. A US
 * title whose own system is listed is therefore not weighed against the other
 * one: `R, TV-MA` names no TV-14 series, although R and TV-14 are close in age.
 */
function entriesForRating(rating, listed) {
  if (!US_SYSTEM_RATINGS[rating.system] || !listed.some(entry => entry.system === rating.system)) return listed;
  return listed.filter(entry => entry.system === rating.system || !US_SYSTEM_RATINGS[entry.system]);
}

/**
 * Is the item's rating one of the ratings a rule lists? Every entry that applies
 * to the item is weighed: one certain match decides, and the answer is "none"
 * only when each of those entries certainly names another rating.
 */
export function matchRatingList(item, entries) {
  const key = certificateKey(item?.certification);
  const keys = entries.map(certificateKey).filter(Boolean);
  if (keys.length === 0) return RATING_COMPARISON_IDS.NONE;
  if (key && (keys.includes(key) || (UNRATED.has(key) && keys.some(entry => UNRATED.has(entry))))) {
    return RATING_COMPARISON_IDS.MATCH;
  }

  const rating = readAgeRating(item?.certification, item?.certification_country);
  if (rating.age === null) return RATING_COMPARISON_IDS.UNKNOWN;

  const listed = entriesForRating(rating,
    keys.filter(entry => !UNRATED.has(entry)).map(entry => readRuleRating(entry, rating.country)));
  const listedUsRatings = new Set(listed.filter(entry => US_SYSTEM_RATINGS[entry.system]).map(entry => entry.code));
  const answers = listed.map(entry => matchListedRating(rating, entry, listedUsRatings));
  return [RATING_COMPARISON_IDS.MATCH, RATING_COMPARISON_IDS.UNKNOWN].find(answer => answers.includes(answer)) ??
    RATING_COMPARISON_IDS.NONE;
}
