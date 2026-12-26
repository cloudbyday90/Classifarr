/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { canonicalGenreName } from '../utils/tmdbGenres.mjs';
import { nameContentCategory } from './contentCategoryText.mjs';
import { SMALL_LIBRARY_ITEMS } from './libraryContentsScore.mjs';
import { AI_PROVIDER, AUTOMATIC_THRESHOLD, PLACEMENT_PAUSE, QUESTION_REASON_IDS, SHORTFALL_IDS, SIMILAR_TITLES_NOT_READY } from './placementQuestionReason.mjs';

/** Everything the operator reads about why a question is asked. The app and Discord both take it from here. */

const LISTED_LIBRARIES = 3;
const reasons = QUESTION_REASON_IDS;
const list = new Intl.ListFormat('en', { type: 'conjunction' });
const languages = new Intl.DisplayNames('en', { type: 'language' });

function nameLanguage(code) {
  try { return languages.of(code) ?? code; } catch { return code; }
}

/** The fields of the contents score: as the start of a fact, and in a list of sources. */
const FIELDS = new Map([
  ['genres', { label: 'Genre', listed: 'genre', nameValue: id => canonicalGenreName(id) ?? id }],
  ['studio', { label: 'Studio', listed: 'studio' }],
  ['rating', { label: 'Age rating', listed: 'age rating' }],
  ['keywords', { label: 'Keyword', listed: 'keywords' }],
  ['language', { label: 'Language', listed: 'language', nameValue: nameLanguage }],
  ['decade', { label: 'Decade', listed: 'decade', nameValue: value => `${value}s` }],
  ['category', { label: 'Category', listed: 'category', nameValue: nameContentCategory }],
]);
/** The sources that are not fields, and the terms that similar titles add to the score. */
const OTHER_SOURCES = new Map([
  ['similar_titles', 'similar titles'], ['neighborMax', 'similar titles'], ['neighborShare', 'similar titles'],
  [SIMILAR_TITLES_NOT_READY, 'similar titles'], ['library_profiles', 'library contents'], [AI_PROVIDER, 'AI provider'],
]);
/** Who was asked and did not answer. */
const SILENT_SOURCES = new Map([
  ['rating', 'the age rating lookup'], ['category', 'the category check'],
  ['similar_titles', 'the model that compares descriptions'], [AI_PROVIDER, 'the AI provider'],
]);

const startSentence = text => text.charAt(0).toUpperCase() + text.slice(1);
const titles = count => (count === 1 ? '1 title' : `${count} titles`);

/** Names of sources, each once. One that has no name here is left out. */
export function nameSources(ids) {
  return [...new Set(ids.map(id => FIELDS.get(id)?.listed ?? OTHER_SOURCES.get(id)).filter(Boolean))];
}

/** A share of 0 to 1 in whole per cent; one that would be rounded to nothing says so. */
function percent(share) {
  const rounded = Math.round(share * 100);
  return share > 0 && rounded === 0 ? 'under 1 %' : `${rounded} %`;
}

function describeValue({ field, value, insideShare, elsewhereShare }, write) {
  const named = FIELDS.get(field);
  if (!named || value === null || value === undefined || !Number.isFinite(insideShare) || !Number.isFinite(elsewhereShare)) return null;
  return `${named.label} ${named.nameValue?.(value) ?? value}: ${write(percent(insideShare), percent(elsewhereShare))}`;
}

const FACTS = new Map([
  ['similar_titles_share', ({ count, of }) => {
    if (!Number.isInteger(count) || !Number.isInteger(of)) return null;
    return count === 0 ? `None of the ${of} most similar titles you own are here.`
      : `${count} of the ${of} most similar titles you own ${count === 1 ? 'is' : 'are'} here.`;
  }],
  ['value_typical', fact => describeValue(fact, (here, elsewhere) => `common here (${here}), less so elsewhere (${elsewhere}).`)],
  ['value_atypical', fact => describeValue(fact, (here, elsewhere) => `rare here (${here}), common elsewhere (${elsewhere}).`)],
  ['declared_rule_match', () => 'Your rule for this library matches.'],
  ['declared_rule_conflict', () => 'Your rule for this library does not match.'],
  ['library_size', ({ count, of }) => (Number.isInteger(count) && Number.isInteger(of)
    ? `Only ${titles(count)} so far; Classifarr needs ${of} to judge by.` : null)],
]);

/** The strongest facts of one side, in their order. A fact that this version cannot put into words is left out. */
export function describeFacts(facts, limit) {
  return facts.map(fact => ({ code: fact.code, text: FACTS.get(fact.code)?.(fact) ?? null }))
    .filter(({ text }) => text !== null).slice(0, limit);
}

export function describeSeparatingTerms(terms) {
  const names = nameSources(terms);
  return names.length > 0 ? `What separates them: ${names.join(', ')}.` : null;
}

function describeFailure(sources) {
  if (sources.includes(AUTOMATIC_THRESHOLD)) {
    return "It couldn't read the threshold for automatic placement. Check it in Settings → Classification → Confidence.";
  }
  const silent = sources.map(source => SILENT_SOURCES.get(source)).filter(Boolean);
  if (silent.length > 0) return `${startSentence(list.format(silent))} didn't answer, so the comparison is incomplete.`;
  if (sources.includes(SIMILAR_TITLES_NOT_READY)) {
    return 'The descriptions in your libraries are still being prepared, so the comparison is incomplete.';
  }
  if (sources.includes('library_profiles')) return 'Your libraries hold too much for Classifarr to compare, so the comparison is incomplete.';
  return 'One source did not answer, so the comparison is incomplete.';
}

/** A library that is gone has no name any more. */
const UNNAMED = 'one of your libraries';

function describeUnreadableLimit(names, item) {
  const [name = UNNAMED] = names, more = names.length - LISTED_LIBRARIES;
  if (names.length > 1) {
    const named = list.format(more > 1 ? [...names.slice(0, LISTED_LIBRARIES), `${more} more`] : names);
    return [`Classifarr couldn't check a limit of ${named} for ${item}.`,
      'They each have a limit that this title gives no value for, so they were left out. Choose one of them if it is right.'];
  }
  return [`Classifarr couldn't check a limit of ${name} for ${item}.`, names.length === 1
    ? `${name} has a limit that this title gives no value for, so ${name} was left out. Choose it if it is right.`
    : 'It has a limit that this title gives no value for, so it was left out. Choose it if it is right.'];
}

function describeNewLibrary({ count, tested }) {
  if (Number.isInteger(count)) return `It has ${count} so far; Classifarr needs ${SMALL_LIBRARY_ITEMS}.`;
  return `Classifarr's last test of itself included only ${titles(tested)} from it; it needs ${SMALL_LIBRARY_ITEMS}.`;
}

/**
 * The sentence that says why Classifarr asks, and what to add to it.
 *
 * @param {object} found from selectQuestionReason
 * @param {{ title: string | null, nameOf: (id: number | null) => string | null, missing?: string[] }} context
 *   `missing` holds the names of what the title or the libraries gave nothing for
 * @returns {{ headline: string, detail: string | null }}
 */
export function describeQuestionReason(found, { title, nameOf, missing = [] }) {
  const item = title ?? 'this title';
  const nameLibrary = id => nameOf(id) ?? UNNAMED;
  const say = (headline, detail = null) => ({ headline, detail });
  switch (found.reason) {
    case reasons.DESTINATION_UNAVAILABLE:
      return say(`The library chosen for ${item} could not be confirmed.`, 'Try again, or choose a library.');
    case reasons.SOURCE_FAILED:
      return say(`Classifarr couldn't finish checking ${item}.`, found.sources.includes(PLACEMENT_PAUSE)
        ? `It couldn't tell whether automatic placement into ${nameLibrary(found.libraryId)} is paused.` : describeFailure(found.sources));
    case reasons.HARD_LIMIT_UNREADABLE:
      return say(...describeUnreadableLimit(found.libraryIds.map(nameOf).filter(name => name !== null), item));
    case reasons.DECLARED_VS_OBSERVED: {
      const leader = nameLibrary(found.libraryId);
      return say(`Your rule and your libraries disagree about ${item}.`, found.ruledLibraryId === null
        ? `Your rule for ${leader} does not match this title, but what ${leader} holds is close to it.`
        : `Your rule points to ${nameLibrary(found.ruledLibraryId)}. What ${leader} holds is closer to this title.`);
    }
    case reasons.NEW_LIBRARY:
      return say(`${nameOf(found.libraryId) ?? startSentence(UNNAMED)} has too few titles to judge by.`, describeNewLibrary(found));
    case reasons.NOT_SEPARABLE: {
      const names = found.libraryIds.map(nameOf);
      return say(names.includes(null) ? 'Two of your libraries hold the same kind of titles.'
        : `${names[0]} and ${names[1]} hold the same kind of titles.`,
      `Classifarr can't tell from their contents which one ${item} belongs in.`);
    }
    case reasons.CLOSE_CANDIDATES:
      return say(`Two libraries fit ${item} about equally.`);
    case reasons.NOT_STRONG_ENOUGH:
      return say(`Classifarr has a best guess for ${item}, but is not sure enough to place it alone.`, {
        [SHORTFALL_IDS.NOT_TESTED]: 'It has not finished testing itself on your libraries.',
        [SHORTFALL_IDS.NOT_RELIABLE]: 'It has not been reliable enough for this library in its own test.',
      }[found.shortfall]);
    case reasons.LIBRARY_PAUSED:
      return say(`Automatic placement into ${nameLibrary(found.libraryId)} is paused, so Classifarr is asking.`);
    case reasons.CONFIRMATION_REQUIRED:
      return say('You asked Classifarr to check with you before every placement.');
    case reasons.AUTOMATIC_PLACEMENT_OFF:
      return say('Strong match from what your libraries hold.', 'Classifarr only suggests from this for now.');
    default:
      return say(`Classifarr found too little to go on for ${item}.`, missing.length > 0 ? `Missing: ${missing.join(', ')}.` : null);
  }
}

/**
 * The two scorings lead with different libraries. Neither is called the right one.
 *
 * @param {{ current: { name: string, share: number | null }, contents: { name: string, share: number }, listed: boolean }} input
 *   `listed` tells whether the question offers the library that scoring from library contents leads with
 */
export function describeDisagreement({ current, contents, listed }) {
  const own = current.share === null ? '' : `; ${current.name} ${current.share}`;
  return `The two scorings disagree. Current scoring suggests ${current.name}. Scoring from library contents suggests ${
    contents.name} (${contents.share} of 100${own}).${listed ? '' : ' Choose it with Another library.'}`;
}
