/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { canonicalGenreName, listTmdbGenres } from '../../utils/tmdbGenres.mjs';

/**
 * Installations made up from a seed: the same seed gives the same titles, libraries and descriptions. Nothing in
 * them comes from a real library. A title belongs to a "kind", which makes some genres, keywords, companies,
 * ratings and descriptions more likely; how kinds are divided over libraries is what makes the setups differ.
 */

const VECTOR_SIZE = 24;
const US_RATINGS = { movie: ['G', 'PG', 'PG-13', 'R'], tv: ['TV-Y', 'TV-PG', 'TV-14', 'TV-MA'] };
const LANGUAGES = ['en', 'ja', 'fr', 'ko'];

/** Mulberry32: small, fast and the same on every machine. */
export function createRandom(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  const normal = () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  const pick = values => values[Math.floor(next() * values.length)];
  /** `count` different values. */
  const sample = (values, count) => {
    const pool = [...values];
    return Array.from({ length: Math.min(count, pool.length) }, () => pool.splice(Math.floor(next() * pool.length), 1)[0]);
  };
  return { next, normal, pick, sample, chance: share => next() < share };
}

function normalize(vector) {
  const length = Math.hypot(...vector);
  return vector.map(value => value / length);
}

function createKind(random, index, mediaType) {
  const genres = listTmdbGenres(mediaType).map(({ id }) => id);
  return {
    index, mediaType,
    mainGenres: random.sample(genres, 3),
    allGenres: genres,
    keywords: Array.from({ length: 14 }, (_, n) => `topic ${mediaType} ${index}-${n}`),
    companies: Array.from({ length: 6 }, (_, n) => ({ id: 1000 + index * 10 + n, name: `Studio ${mediaType} ${index}-${n}` })),
    rating: random.pick(US_RATINGS[mediaType]),
    category: index % 3 === 0 ? `category-${index}` : null,
    direction: normalize(Array.from({ length: VECTOR_SIZE }, random.normal)),
  };
}

function createTitle(random, kind, number) {
  const mainGenres = kind.mainGenres.filter((_, n) => random.chance([0.85, 0.6, 0.35][n]));
  const genres = [...new Set([...mainGenres, ...(mainGenres.length === 0 || random.chance(0.4) ? [random.pick(kind.allGenres)] : [])])];
  const keywords = [...random.sample(kind.keywords, 3), ...Array.from({ length: 3 }, () => `common ${Math.floor(random.next() * 80)}`)];
  const shared = Math.floor(random.next() * 40);
  const companies = [random.chance(0.6) ? random.pick(kind.companies) : null, { id: 1 + shared, name: `Shared Studio ${shared}` }].filter(Boolean);
  return {
    key: `${kind.mediaType}:${number}`, tmdbId: number, mediaType: kind.mediaType, kind: kind.index,
    genres,
    keywords: random.chance(0.09) ? [] : [...new Set(keywords)],
    companies: random.chance(0.05) ? [] : companies,
    rating: random.chance(0.13) ? null
      : { country: 'US', code: random.chance(0.7) ? kind.rating : random.pick(US_RATINGS[kind.mediaType]) },
    language: random.chance(0.75) ? 'en' : random.pick(LANGUAGES),
    year: 1960 + Math.floor(random.next() * 65),
    category: kind.category && random.chance(0.7) ? kind.category : null,
    description: random.chance(0.01) ? null
      : normalize(kind.direction.map(value => value * 2.2 + random.normal() / Math.sqrt(VECTOR_SIZE) * 2)),
  };
}

/**
 * @param {object} options
 * @param {number} options.seed
 * @param {number} [options.titles] how many titles of each media type
 * @param {number} [options.kinds] how many kinds of content there are
 * @param {string[]} [options.mediaTypes]
 * @param {(title: object, random: object) => number[]} options.place the libraries that hold a title; none drops it
 */
export function generateInstallation({ seed, titles: count = 900, kinds: kindCount = 8, mediaTypes = ['movie'], place }) {
  const random = createRandom(seed);
  const titles = mediaTypes.flatMap((mediaType) => {
    const kinds = Array.from({ length: kindCount }, (_, index) => createKind(random, index, mediaType));
    return Array.from({ length: count }, (_, number) => createTitle(random, random.pick(kinds), number + 1));
  }).map(title => ({ ...title, libraryIds: place(title, random) })).filter(({ libraryIds }) => libraryIds.length > 0);
  return { titles, libraryIds: [...new Set(titles.flatMap(({ libraryIds }) => libraryIds))].sort((a, b) => a - b) };
}

/** Which kinds each library holds; two in a hundred titles sit in the wrong one, as in any real collection. */
const byKind = libraries => ({ kind }, random) => [random.chance(0.02)
  ? 1 + Math.floor(random.next() * libraries.length)
  : 1 + libraries.findIndex(kinds => kinds.includes(kind))];

function firstPerLibrary(limit, place) {
  const held = new Map();
  return (title, random) => place(title, random).filter((id) => {
    held.set(id, (held.get(id) ?? 0) + 1);
    return held.get(id) <= limit;
  });
}

const SIX_LIBRARIES = [[0, 1], [2], [3], [4, 5], [6], [7]];

/** Every setup is a function of the seed. */
export const GENERATED_SETUPS = Object.freeze({
  /** One broad library beside narrower ones. */
  different_contents: seed => generateInstallation({ seed, place: byKind([[0, 1, 2, 3], [4, 5], [6], [7]]) }),
  same_contents_halves: seed => generateInstallation({ seed, place: (_, random) => [random.chance(0.5) ? 1 : 2] }),
  same_contents_80_20: seed => generateInstallation({ seed, place: (_, random) => [random.chance(0.8) ? 1 : 2] }),
  /** Every library of different_contents divided over two libraries at random. */
  different_contents_each_halved: seed => generateInstallation({ seed, titles: 1200,
    place: (title, random) => byKind([[0, 1, 2, 3], [4, 5], [6], [7]])(title, random).map(id => id * 2 - Number(random.chance(0.5))) }),
  /** The second library holds copies of most titles of the first, as a 4K library does. */
  twins: seed => generateInstallation({ seed, place: (_, random) => (random.chance(0.7) ? [1, 2] : [1]) }),
  one_library_per_media_type: seed => generateInstallation({ seed, titles: 300, mediaTypes: ['movie', 'tv'],
    place: ({ mediaType }) => [mediaType === 'movie' ? 1 : 2] }),
  one_dominant_several_tiny: seed => generateInstallation({ seed, titles: 1200, kinds: 12,
    place: firstPerLibrary(1000, ({ kind }, random) => (kind < 8 ? [1] : random.chance(0.25) ? [kind - 6] : [1])) }),
  new_5_per_library: seed => generateInstallation({ seed, place: firstPerLibrary(5, byKind(SIX_LIBRARIES)) }),
  new_20_per_library: seed => generateInstallation({ seed, place: firstPerLibrary(20, byKind(SIX_LIBRARIES)) }),
  new_50_per_library: seed => generateInstallation({ seed, place: firstPerLibrary(50, byKind(SIX_LIBRARIES)) }),
  split_by_language: seed => generateInstallation({ seed, titles: 1100, place: ({ language }) => [1 + LANGUAGES.indexOf(language)] }),
  split_by_decade: seed => generateInstallation({ seed, place: ({ year }) => [1 + Math.floor((year - 1960) / 10)] }),
  split_by_rating: seed => generateInstallation({ seed,
    place: ({ rating }) => [rating ? 2 + US_RATINGS.movie.indexOf(rating.code) : 1] }),
  many_small_libraries: seed => generateInstallation({ seed, titles: 1200, kinds: 32, place: ({ kind }) => [1 + kind] }),
});

const catalogueNames = genres => genres.map(canonicalGenreName);

/** A media_server_items row. `observed: false` is an item that TMDB has not been asked about yet. */
export function toLibraryRow(title, libraryId, { observed = true, genreIds = true, genreNames = catalogueNames,
  certificate = ({ code }) => code } = {}) {
  return {
    library_id: libraryId, media_type: title.mediaType, tmdb_id: title.tmdbId, year: title.year,
    genres: genreNames(title.genres), studio: title.companies[0]?.name ?? null,
    content_rating: title.rating ? certificate(title.rating) : null,
    metadata: {
      ...(observed ? { inventory_tmdb: { version: 1, tmdb_id: title.tmdbId, media_type: title.mediaType, keywords: title.keywords,
        original_language: title.language, production_companies: title.companies, ...(genreIds ? { genre_ids: title.genres } : {}) } } : {}),
      content_categories: { version: 1, status: title.category ? 'detected' : 'none',
        detections: title.category ? [{ type: title.category, strength: 'strong', evidence: ['keyword'] }] : [] },
    },
  };
}

/** The metadata of a request for the same title, as TMDB enrichment and category detection leave it. */
export function toRequestMetadata(title, { genreIds = true, genreNames = catalogueNames } = {}) {
  return {
    media_type: title.mediaType, tmdb_id: title.tmdbId, year: String(title.year),
    genres: genreNames(title.genres), ...(genreIds ? { genre_ids: title.genres } : {}),
    keywords: title.keywords, production_companies: title.companies, original_language: title.language,
    certification: title.rating?.code ?? 'NR', ...(title.rating ? { certification_country: title.rating.country } : {}),
    contentAnalysis: { analyzed: true, status: title.category ? 'detected' : 'none',
      detections: title.category ? [{ type: title.category, strength: 'strong' }] : [] },
  };
}
