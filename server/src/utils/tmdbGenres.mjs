/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { normalizeMetadataListLower } from './metadataNormalization.mjs';

/**
 * The one genre vocabulary. TMDB uses different lists for movies and TV, and
 * its names follow the configured language, so genres are compared by TMDB ID.
 *
 * IDs and English names: https://developer.themoviedb.org/reference/genre-movie-list
 * and https://developer.themoviedb.org/reference/genre-tv-list
 */
const GENRES = Object.freeze([
  { id: 12, name: 'Adventure', mediaTypes: ['movie'] },
  { id: 14, name: 'Fantasy', mediaTypes: ['movie'] },
  { id: 16, name: 'Animation', mediaTypes: ['movie', 'tv'] },
  { id: 18, name: 'Drama', mediaTypes: ['movie', 'tv'] },
  { id: 27, name: 'Horror', mediaTypes: ['movie'] },
  { id: 28, name: 'Action', mediaTypes: ['movie'] },
  { id: 35, name: 'Comedy', mediaTypes: ['movie', 'tv'] },
  { id: 36, name: 'History', mediaTypes: ['movie'] },
  { id: 37, name: 'Western', mediaTypes: ['movie', 'tv'] },
  { id: 53, name: 'Thriller', mediaTypes: ['movie'] },
  { id: 80, name: 'Crime', mediaTypes: ['movie', 'tv'] },
  { id: 99, name: 'Documentary', mediaTypes: ['movie', 'tv'] },
  { id: 878, name: 'Science Fiction', mediaTypes: ['movie'] },
  { id: 9648, name: 'Mystery', mediaTypes: ['movie', 'tv'] },
  { id: 10402, name: 'Music', mediaTypes: ['movie'] },
  { id: 10749, name: 'Romance', mediaTypes: ['movie'] },
  { id: 10751, name: 'Family', mediaTypes: ['movie', 'tv'] },
  { id: 10752, name: 'War', mediaTypes: ['movie'] },
  { id: 10759, name: 'Action & Adventure', mediaTypes: ['tv'] },
  { id: 10762, name: 'Kids', mediaTypes: ['tv'] },
  { id: 10763, name: 'News', mediaTypes: ['tv'] },
  { id: 10764, name: 'Reality', mediaTypes: ['tv'] },
  { id: 10765, name: 'Sci-Fi & Fantasy', mediaTypes: ['tv'] },
  { id: 10766, name: 'Soap', mediaTypes: ['tv'] },
  { id: 10767, name: 'Talk', mediaTypes: ['tv'] },
  { id: 10768, name: 'War & Politics', mediaTypes: ['tv'] },
  { id: 10770, name: 'TV Movie', mediaTypes: ['movie'] },
].map(genre => Object.freeze({ ...genre, mediaTypes: Object.freeze(genre.mediaTypes) })));

/** TV genres that join several single genres. TMDB offers nothing narrower for TV. */
const COMBINED_GENRE_PARTS = Object.freeze({
  10759: Object.freeze([28, 12]),
  10765: Object.freeze([878, 14]),
  10768: Object.freeze([10752]),
});

/**
 * Other spellings of the same genres: common media-server names, then the names
 * TMDB itself shows in other languages (German from the API reference; French,
 * Spanish, Italian, Portuguese and Dutch from themoviedb.org's genre filter).
 * Add a spelling here and nowhere else.
 */
const GENRE_ALIASES = Object.freeze({
  12: ['Abenteuer', 'Aventure', 'Aventura', 'Avventura', 'Avontuur'],
  14: ['Fantastique', 'Fantasía', 'Fantasia', 'Fantasie'],
  16: ['Animated', 'Animación', 'Animazione', 'Animação', 'Animatie'],
  18: ['Drame', 'Dramma'],
  27: ['Horreur', 'Terror'],
  28: ['Acción', 'Azione', 'Ação', 'Actie'],
  35: ['Komödie', 'Comédie', 'Comedia', 'Commedia', 'Komedie'],
  36: ['Historical', 'Historie', 'Histoire', 'Historia', 'Storia', 'História', 'Historisch'],
  37: ['Faroeste'],
  53: ['Suspense'],
  80: ['Krimi', 'Crimen', 'Misdaad'],
  99: ['Documentaries', 'Dokumentarfilm', 'Documentaire', 'Documental', 'Documentario', 'Documentário'],
  878: ['Sci-Fi', 'SciFi', 'Ciencia ficción', 'Fantascienza', 'Ficção científica', 'Sciencefiction'],
  9648: ['Mystère', 'Misterio', 'Mistero', 'Mistério', 'Mysterie'],
  10402: ['Musik', 'Musique', 'Música', 'Musica', 'Muziek'],
  10749: ['Romantic', 'Liebesfilm', 'Romantiek'],
  10751: ['Familie', 'Familial', 'Familia', 'Famiglia', 'Família'],
  10752: ['Kriegsfilm', 'Guerre', 'Bélica', 'Guerra', 'Oorlog'],
  10759: ['Action Adventure'],
  10762: ['Children', "Children's"],
  10764: ['Reality TV'],
  10765: ['Science Fiction & Fantasy', 'Science-Fiction & Fantastique'],
  10766: ['Soap Opera'],
  10767: ['Talk Show'],
  10770: ['Television Movie', 'TV-Film', 'Téléfilm', 'Película de TV', 'Televisione film', 'Cinema TV'],
});

const MAX_GENRE_IDS = 64;
const MAX_GENRE_NAME_LENGTH = 120;
const MEDIA_TYPES = new Set(['movie', 'tv']);

export const GENRE_MATCH_IDS = Object.freeze({
  /** The item has this genre. */
  MATCH: 'match',
  /** The item has a combined TV genre that includes this one; TMDB cannot say more. */
  WIDER: 'wider',
  /** The item's genres are known and this is not one of them. */
  NONE: 'none',
  /** The item's genres are missing or could not all be read. */
  UNKNOWN: 'unknown',
  /** TMDB has this genre, but never gives it to this media type. */
  NOT_CHECKABLE: 'not_checkable',
  /** The name is no known genre, and the item does not carry it. */
  NOT_RECOGNIZED: 'not_recognized',
});

export const GENRE_CHECK_STATUS_IDS = Object.freeze({
  CHECKABLE: 'checkable',
  WIDER_ONLY: 'wider_genre_only',
  NOT_CHECKABLE: 'not_available_for_media_type',
  NOT_RECOGNIZED: 'not_recognized',
});

/** Case, accents, punctuation and "&"/"and" do not distinguish genre names. */
function genreNameKey(value) {
  if (typeof value !== 'string' || value.length > MAX_GENRE_NAME_LENGTH) return '';
  return value.normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const genreById = new Map(GENRES.map(genre => [genre.id, genre]));
const genreIdByKey = new Map(/** @type {[string, number][]} */ ([
  ...GENRES.map(genre => [genreNameKey(genre.name), genre.id]),
  ...Object.entries(GENRE_ALIASES).flatMap(([id, names]) => names.map(name => [genreNameKey(name), Number(id)])),
]));
const combinedGenreIdsByPart = new Map();
for (const [combinedId, parts] of Object.entries(COMBINED_GENRE_PARTS)) {
  for (const part of parts) {
    combinedGenreIdsByPart.set(part, [...(combinedGenreIdsByPart.get(part) ?? []), Number(combinedId)]);
  }
}

function knownMediaType(value) {
  const mediaType = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return MEDIA_TYPES.has(mediaType) ? mediaType : null;
}

/** A missing media type is compared against both lists. */
function hasMediaType(id, mediaType) {
  return mediaType === null || genreById.get(id)?.mediaTypes.includes(mediaType) === true;
}

export function listTmdbGenres(mediaType) {
  return GENRES.filter(genre => genre.mediaTypes.includes(mediaType));
}

export function canonicalGenreName(id) {
  return genreById.get(id)?.name ?? null;
}

/** An unlisted name resolves to null, which callers must read as unknown. */
export function genreIdForName(name) {
  const key = genreNameKey(name);
  return key ? genreIdByKey.get(key) ?? null : null;
}

/** Null means the list is absent or unusable; [] means TMDB listed no genres. */
export function normalizeGenreIds(value) {
  if (!Array.isArray(value) || value.length > MAX_GENRE_IDS ||
    value.some(id => !Number.isSafeInteger(id) || id <= 0)) return null;
  return [...new Set(value)];
}

/** Genre IDs from a TMDB details or search answer. */
export function tmdbGenreIds(details) {
  return normalizeGenreIds(Array.isArray(details?.genres)
    ? details.genres.map(genre => genre?.id)
    : details?.genre_ids);
}

/** The optional field in the shape every payload and metadata builder spreads. */
export function carryGenreIds(source) {
  const genreIds = normalizeGenreIds(source?.genre_ids);
  return genreIds === null ? {} : { genre_ids: genreIds };
}

/**
 * Everything known about an item's genres. `complete` is false when a genre is
 * missing or unreadable, so the absence of a genre proves nothing.
 */
export function readItemGenres(item) {
  const names = normalizeMetadataListLower(item?.genres);
  const suppliedIds = normalizeGenreIds(item?.genre_ids) ?? [];
  const nameIds = names.map(genreIdForName);
  return {
    names,
    ids: new Set([...suppliedIds, ...nameIds.filter(id => id !== null)]),
    complete: suppliedIds.length > 0 || (names.length > 0 && !nameIds.includes(null)),
  };
}

/** Null when TMDB would give this media type one of several genres, so the name decides none of them. */
function catalogueGenreIds(id, mediaType) {
  if (hasMediaType(id, mediaType)) return [id];
  const wider = (combinedGenreIdsByPart.get(id) ?? []).filter(value => hasMediaType(value, mediaType));
  return wider.length > 0 || !Object.hasOwn(COMBINED_GENRE_PARTS, id) ? wider : null;
}

/**
 * The genres TMDB lists for a title, for comparing titles with each other. TMDB's own answer decides when it
 * is known. Otherwise the media server's names are read as the genres TMDB uses for this media type.
 * `complete` is false when a name could not be read: a genre missing from `ids` may then still apply.
 */
export function readCatalogueGenres(item, mediaType) {
  const suppliedIds = normalizeGenreIds(item?.genre_ids);
  if (suppliedIds !== null) return { ids: suppliedIds, complete: true, fromCatalogue: true };

  const read = normalizeMetadataListLower(item?.genres)
    .map(genreIdForName)
    .map(id => (id === null ? null : catalogueGenreIds(id, knownMediaType(mediaType))));
  return { ids: [...new Set(read.flatMap(ids => ids ?? []))], complete: !read.includes(null), fromCatalogue: false };
}

function reachableGenreIds(id, mediaType) {
  const widerIds = combinedGenreIdsByPart.get(id) ?? [];
  const exact = [id, ...(COMBINED_GENRE_PARTS[id] ?? [])].filter(value => hasMediaType(value, mediaType));
  return { exact, wider: widerIds.filter(value => hasMediaType(value, mediaType)) };
}

/**
 * The item's genres that a configured name refers to. Two names that rest on
 * the same item genre are the same evidence, however they are spelled.
 */
export function matchedGenreIds(term, itemGenres) {
  const id = genreIdForName(term);
  if (id === null) return [];
  const own = [id, ...(COMBINED_GENRE_PARTS[id] ?? [])].filter(value => itemGenres.ids.has(value));
  return own.length > 0 ? own : (combinedGenreIdsByPart.get(id) ?? []).filter(value => itemGenres.ids.has(value));
}

/** Compare one configured genre name with an item read by readItemGenres. */
export function compareGenreTerm(term, itemGenres, rawMediaType) {
  const name = String(term ?? '').trim().toLowerCase();
  if (itemGenres.names.includes(name)) return GENRE_MATCH_IDS.MATCH;

  const id = genreIdForName(name);
  if (id === null) return GENRE_MATCH_IDS.NOT_RECOGNIZED;
  if ([id, ...(COMBINED_GENRE_PARTS[id] ?? [])].some(value => itemGenres.ids.has(value))) return GENRE_MATCH_IDS.MATCH;
  if ((combinedGenreIdsByPart.get(id) ?? []).some(value => itemGenres.ids.has(value))) return GENRE_MATCH_IDS.WIDER;

  const { exact, wider } = reachableGenreIds(id, knownMediaType(rawMediaType));
  if (exact.length === 0 && wider.length === 0) return GENRE_MATCH_IDS.NOT_CHECKABLE;
  return itemGenres.complete ? GENRE_MATCH_IDS.NONE : GENRE_MATCH_IDS.UNKNOWN;
}

/** What the policy editor can say about a genre before any title is evaluated. */
export function describeGenreCheck(term, rawMediaType) {
  const genre = String(term ?? '').trim();
  const describe = (statusId, widerGenre = null) => ({ genre, statusId, widerGenre });
  const id = genreIdForName(genre);
  if (id === null) return describe(GENRE_CHECK_STATUS_IDS.NOT_RECOGNIZED);

  const { exact, wider } = reachableGenreIds(id, knownMediaType(rawMediaType));
  if (exact.length > 0) return describe(GENRE_CHECK_STATUS_IDS.CHECKABLE);
  return wider.length > 0
    ? describe(GENRE_CHECK_STATUS_IDS.WIDER_ONLY, canonicalGenreName(wider[0]))
    : describe(GENRE_CHECK_STATUS_IDS.NOT_CHECKABLE);
}

export function isGenreTermCheckable(term, mediaType) {
  return [GENRE_CHECK_STATUS_IDS.CHECKABLE, GENRE_CHECK_STATUS_IDS.WIDER_ONLY]
    .includes(describeGenreCheck(term, mediaType).statusId);
}
