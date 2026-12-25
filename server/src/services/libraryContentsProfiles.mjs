/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { INVENTORY_PROFILE_FEATURE_BUDGET, isEvidenceBudgetError } from './evaluationEvidenceBudget.mjs';
import { learnInventoryProfiles } from './inventoryLearnedProfiles.mjs';
import { scoreInventoryProfileFields } from './inventoryProfileScoring.mjs';
import { GENRE_SOURCES } from './libraryContentsProjection.mjs';

const PROFILE_SIZE_BUDGET = 'inventory_profile_budget';
const LIST_FIELDS = Object.freeze(['studio', 'keywords', 'category']);
const SINGLE_FIELDS = Object.freeze(['rating', 'language', 'decade']);
const PLAIN_FIELDS = Object.freeze(['studio', 'keywords', 'language', 'decade', 'category']);
const HAS_GENRE = 'yes';
const LACKS_GENRE = 'no';

const genreColumn = id => `genre:${id}`;
const ratingColumn = rating => `rating:${rating.split('/')[0]}`;
const union = lists => [...new Set(lists.flat())];

/**
 * Where each value of a field is counted. Two titles are compared only in a column that both are known in:
 * - every genre has its own column, because a title whose genre names could not all be read is known to have
 *   some genres and to lack others, while the rest stay open;
 * - every country has its own rating column, because a German rating says nothing about US ones.
 */
function comparableValues(contents, field) {
  if (field === 'genres') return contents.genres.map(id => ({ value: id, column: genreColumn(id), term: HAS_GENRE }));
  if (field === 'rating') {
    return contents.rating ? [{ value: contents.rating, column: ratingColumn(contents.rating), term: contents.rating }] : [];
  }
  return [contents[field] ?? []].flat().map(value => ({ value, column: field, term: value }));
}

/** Copies in several libraries are one title. The best genre source counts; copies that contradict each other say nothing. */
function mergeCopies(copies) {
  if (copies.length === 1) return copies[0];
  const withGenres = copies.filter(copy => copy.genres.length > 0);
  const genresFrom = Object.values(GENRE_SOURCES).find(source => withGenres.some(copy => copy.genresFrom === source));
  const single = field => {
    const values = union(copies.map(copy => copy[field] ?? []));
    return values.length === 1 ? values[0] : null;
  };
  return {
    genres: union(withGenres.filter(copy => copy.genresFrom === genresFrom).map(copy => copy.genres)),
    genresFrom,
    ...Object.fromEntries(LIST_FIELDS.map(field => [field, union(copies.map(copy => copy[field])).sort()])),
    ...Object.fromEntries(SINGLE_FIELDS.map(field => [field, single(field)])),
  };
}

function collectTitles(entries) {
  const titles = new Map();
  for (const { key, libraryId, contents } of entries) {
    const title = titles.get(key) ?? { libraryIds: new Set(), copies: [] };
    title.libraryIds.add(libraryId);
    title.copies.push(contents);
    titles.set(key, title);
  }
  return [...titles].map(([key, { libraryIds, copies }]) => ({ key, libraryIds: [...libraryIds], contents: mergeCopies(copies) }));
}

/**
 * What the media server's names tell per library: the genres they show, and whether some could not be read.
 * An unread name can hide any genre that the library never shows, but none that it does show.
 */
function readNamedGenres(titles) {
  const named = new Map();
  for (const { libraryIds, contents } of titles) {
    if (contents.genresFrom === GENRE_SOURCES.CATALOGUE) continue;
    for (const id of libraryIds) {
      const library = named.get(id) ?? { shown: new Set(), unread: false };
      contents.genres.forEach(genre => library.shown.add(genre));
      library.unread ||= contents.genresFrom === GENRE_SOURCES.SOME_NAMES;
      named.set(id, library);
    }
  }
  return named;
}

function describeTitle({ libraryIds, contents }, genres, namedGenres) {
  const values = Object.fromEntries(PLAIN_FIELDS.map(field => [field, contents[field]]));
  if (contents.rating) values[ratingColumn(contents.rating)] = contents.rating;
  if (contents.genres.length === 0) return values;
  const lacks = genre => contents.genresFrom === GENRE_SOURCES.CATALOGUE || libraryIds.every((id) => {
    const { shown, unread } = namedGenres.get(id);
    return !unread || shown.has(genre);
  });
  for (const genre of genres) {
    if (contents.genres.includes(genre)) values[genreColumn(genre)] = HAS_GENRE;
    else if (lacks(genre)) values[genreColumn(genre)] = LACKS_GENRE;
  }
  return values;
}

/** Too much content for the learner is a state to report. Any other error is a defect and is thrown. */
function reachedLimit(error) {
  if (isEvidenceBudgetError(error, INVENTORY_PROFILE_FEATURE_BUDGET)) return INVENTORY_PROFILE_FEATURE_BUDGET;
  if (error.message === PROFILE_SIZE_BUDGET) return PROFILE_SIZE_BUDGET;
  throw error;
}

/**
 * Learns what sets the libraries of one media type apart.
 *
 * @param {{ entries: { key: string, libraryId: number, contents: object }[], libraryIds: number[], mediaType: string }} input
 *   One entry per library item, with contents from projectLibraryContents. `key` identifies the title, so copies
 *   in several libraries share it. Leave out the title being scored, its fold and placements nobody has reviewed.
 */
export function learnLibraryContents({ entries, libraryIds, mediaType }) {
  const titles = collectTitles(entries);
  const itemCounts = new Map(libraryIds.map(id => [id, 0]));
  for (const title of titles) for (const id of title.libraryIds) itemCounts.set(id, (itemCounts.get(id) ?? 0) + 1);

  const genres = union(titles.map(({ contents }) => contents.genres));
  const ratings = union(titles.map(({ contents }) => contents.rating ?? []));
  const namedGenres = readNamedGenres(titles);
  const metadata = new Map(titles.map(title => [title.key, describeTitle(title, genres, namedGenres)]));
  const documents = titles.map(({ key, libraryIds: ids }) => ({ key, hash: key, type: mediaType, libraryIds: ids }));
  try {
    const model = learnInventoryProfiles(documents, metadata, libraryIds.map(id => ({ id, media_type: mediaType })), new Set(),
      { fields: [...PLAIN_FIELDS, ...union(ratings.map(ratingColumn)), ...genres.map(genreColumn)] });
    return { status: 'available', limit: null, model, itemCounts };
  } catch (error) {
    return { status: 'over_limit', limit: reachedLimit(error), model: null, itemCounts };
  }
}

/** scoreInventoryProfileFields for these values. Null means that they tell nothing about this library. */
function scoreValues(model, libraryId, values) {
  const metadata = {};
  for (const { column, term } of values) metadata[column] = [...(metadata[column] ?? []), term];
  const scores = Object.values(scoreInventoryProfileFields(model, libraryId, metadata, Object.keys(metadata)))
    .filter(Number.isFinite);
  return scores.length > 0 ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null;
}

/** How much more typical a title's field is of this library than of the others. Null when it cannot be told. */
export function scoreContentsField({ model }, libraryId, contents, field) {
  return model ? scoreValues(model, libraryId, comparableValues(contents, field)) : null;
}

/** Each value of the title that sets this library apart, with its share inside the library and in the others. */
export function describeContentsValues({ model }, libraryId, contents, field) {
  const profile = model?.profiles.get(libraryId);
  if (!profile) return [];
  return comparableValues(contents, field).flatMap((entry) => {
    const score = scoreValues(model, libraryId, [entry]);
    if (!score) return [];
    const local = profile.fields[entry.column], all = model.background.get(profile.mediaType)[entry.column];
    const inside = local.counts.get(entry.term) ?? 0;
    return [{ value: entry.value, score, insideShare: inside / local.total,
      elsewhereShare: Math.max(0, all.counts.get(entry.term) - inside) / (all.total - local.total) }];
  });
}
