/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { certificateAgeBand } from '../utils/ageRatings.mjs';
import {
  catalogueKeywordContaining, catalogueKeywordEnding, matchCatalogueKeyword, matchText, matchWholeValue,
  normalizeKeywordSet, normalizeText,
} from '../utils/evidenceTextMatch.mjs';
import { canonicalGenreName, normalizeGenreIds, readItemGenres } from '../utils/tmdbGenres.mjs';
import { CONTENT_CATEGORY_DEFINITIONS, CONTENT_CATEGORY_DEFINITIONS_VERSION } from './contentCategoryDefinitions.mjs';

export const EVIDENCE_STRENGTHS = Object.freeze({ STRONG: 'strong', SUPPORTING: 'supporting' });

// Kept for readers of the earlier result. It is no probability and is never shown as one.
const COMPATIBILITY_CONFIDENCE = Object.freeze({ strong: 90, supporting: 60 });
const TYPE_ORDER = new Map(CONTENT_CATEGORY_DEFINITIONS.map(({ type }, index) => [type, index]));

/** Each field that lists terms: the kind of evidence it gives and how one term is found. */
const TERM_FIELDS = Object.freeze({
  genreName: { kind: 'genre', holds: (item, term) => item.genres.names.some(name => matchWholeValue(name, term)) },
  keywords: { kind: 'keyword', holds: (item, term) => matchCatalogueKeyword(item.keywords, term) },
  keywordsContaining: { kind: 'keyword', holds: (item, term) => catalogueKeywordContaining(item.keywords, term) },
  keywordsEnding: { kind: 'keyword', holds: (item, term) => catalogueKeywordEnding(item.keywords, term) },
  title: { kind: 'title', holds: (item, term) => matchText(item.title, term) },
  text: { kind: 'text', holds: (item, term) => matchText(item.title, term) || matchText(item.overview, term) },
});

function readItem(metadata) {
  const genres = readItemGenres(metadata);
  return {
    genres,
    suppliedGenreIds: new Set(normalizeGenreIds(metadata.genre_ids) ?? []),
    keywords: normalizeKeywordSet(metadata.keywords),
    title: normalizeText(metadata.title),
    overview: normalizeText(metadata.overview),
    language: metadata.original_language,
    mediaType: metadata.media_type,
    certificateBand: certificateAgeBand(metadata.certification || metadata.content_rating, metadata.certification_country),
  };
}

/** The evidence of a rule whose conditions all hold, otherwise an empty list. */
function evaluateRule(rule, item, genreIds = item.genres.ids) {
  const genre = rule.genre?.find(id => genreIds.has(id));
  if ((rule.genre && genre === undefined)
    || (rule.withoutGenre && item.genres.ids.has(rule.withoutGenre))
    || (rule.language && !matchWholeValue(item.language, rule.language))
    || (rule.mediaType && !matchWholeValue(item.mediaType, rule.mediaType))
    || (rule.certificateBand && item.certificateBand !== rule.certificateBand)) return [];

  const fields = Object.keys(TERM_FIELDS).filter(field => rule[field]);
  if (fields.length > 0) {
    return fields.flatMap(field => rule[field]
      .filter(term => TERM_FIELDS[field].holds(item, term))
      .map(value => ({ kind: TERM_FIELDS[field].kind, value })));
  }

  const parts = [
    rule.language && ['language', rule.language],
    rule.mediaType && ['media_type', rule.mediaType],
    rule.genre && ['genre', canonicalGenreName(genre).toLowerCase()],
    rule.certificateBand && ['certification', rule.certificateBand],
  ].filter(Boolean);
  return [{ kind: parts.map(([kind]) => kind).join('+'), value: parts.map(([, value]) => value).join('+') }];
}

function detectCategory(definition, item) {
  // A genre name can be translated or wrong, so only the item's TMDB genre IDs may speak against a category.
  if (definition.veto.some(rule => evaluateRule(rule, item, item.suppliedGenreIds).length > 0)) return null;
  const strong = definition.strong.flatMap(rule => evaluateRule(rule, item));
  const supporting = definition.supporting.flatMap(rule => evaluateRule(rule, item));
  const evidence = new Map([...strong, ...supporting].map(entry => [`${entry.kind}: ${entry.value}`, entry]));
  return evidence.size === 0 ? null : {
    type: definition.type,
    strength: strong.length > 0 ? EVIDENCE_STRENGTHS.STRONG : EVIDENCE_STRENGTHS.SUPPORTING,
    evidence: [...evidence.values()],
    suggestedLabels: [...definition.suggestedLabels],
  };
}

function compareDetections(left, right) {
  const weaker = Number(left.strength !== EVIDENCE_STRENGTHS.STRONG) - Number(right.strength !== EVIDENCE_STRENGTHS.STRONG);
  return weaker || TYPE_ORDER.get(left.type) - TYPE_ORDER.get(right.type);
}

/** The result for a sorted list of detections. */
function resultOf(detections) {
  const best = detections[0];
  return {
    status: best ? 'detected' : 'none',
    detections,
    bestMatch: best ? {
      type: best.type,
      strength: best.strength,
      confidence: COMPATIBILITY_CONFIDENCE[best.strength],
      reasoning: best.evidence.map(({ kind, value }) => `${kind}: ${value}`),
      suggestedLabels: best.suggestedLabels,
    } : null,
    definitionsVersion: CONTENT_CATEGORY_DEFINITIONS_VERSION,
  };
}

/**
 * Which categories the metadata of one item proves (strong) or suggests (supporting).
 * A missing field, an unlisted genre name and an unreadable certificate prove nothing in either direction.
 * Evidence names terms of the definitions, never text of the item.
 */
export function detectContentCategories(metadata, { definitions = CONTENT_CATEGORY_DEFINITIONS } = {}) {
  const item = readItem(metadata);
  return resultOf(definitions.map(definition => detectCategory(definition, item)).filter(Boolean).sort(compareDetections));
}

export function keepStrongDetections(result) {
  return resultOf(result.detections.filter(({ strength }) => strength === EVIDENCE_STRENGTHS.STRONG));
}
