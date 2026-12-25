/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import {
  GENRE_CHECK_STATUS_IDS,
  GENRE_MATCH_IDS,
  canonicalGenreName,
  carryGenreIds,
  compareGenreTerm,
  describeGenreCheck,
  genreIdForName,
  isGenreTermCheckable,
  listTmdbGenres,
  normalizeGenreIds,
  readCatalogueGenres,
  readItemGenres,
  tmdbGenreIds,
} from '../utils/tmdbGenres.mjs';

const { MATCH, WIDER, NONE, UNKNOWN, NOT_CHECKABLE, NOT_RECOGNIZED } = GENRE_MATCH_IDS;
const compare = (term, item) => compareGenreTerm(term, readItemGenres(item), item.media_type);

describe('TMDB genre list', () => {
  // The two lists published at developer.themoviedb.org (genre-movie-list and genre-tv-list).
  test('holds exactly the published movie genres', () => {
    expect(Object.fromEntries(listTmdbGenres('movie').map(genre => [genre.id, genre.name]))).toEqual({
      12: 'Adventure', 14: 'Fantasy', 16: 'Animation', 18: 'Drama', 27: 'Horror', 28: 'Action', 35: 'Comedy',
      36: 'History', 37: 'Western', 53: 'Thriller', 80: 'Crime', 99: 'Documentary', 878: 'Science Fiction',
      9648: 'Mystery', 10402: 'Music', 10749: 'Romance', 10751: 'Family', 10752: 'War', 10770: 'TV Movie',
    });
  });

  test('holds exactly the published TV genres', () => {
    expect(Object.fromEntries(listTmdbGenres('tv').map(genre => [genre.id, genre.name]))).toEqual({
      16: 'Animation', 18: 'Drama', 35: 'Comedy', 37: 'Western', 80: 'Crime', 99: 'Documentary',
      9648: 'Mystery', 10751: 'Family', 10759: 'Action & Adventure', 10762: 'Kids', 10763: 'News',
      10764: 'Reality', 10765: 'Sci-Fi & Fantasy', 10766: 'Soap', 10767: 'Talk', 10768: 'War & Politics',
    });
  });

  test('gives the canonical name for an ID', () => {
    expect(canonicalGenreName(878)).toBe('Science Fiction');
    expect(canonicalGenreName(424242)).toBeNull();
  });
});

describe('genreIdForName', () => {
  test.each([
    ['Sci-Fi', 878], ['science fiction', 878], ['SCIFI', 878], ['Sci-Fi & Fantasy', 10765],
    ['Sci-Fi and Fantasy', 10765], ['Action/Adventure', 10759], ['Reality-TV', 10764], ['Talk Show', 10767],
    ['Soap Opera', 10766], ["Children's", 10762], ['Tv movie', 10770],
    ['Komödie', 35], ['Abenteuer', 12], ['Ciencia ficción', 878], ['Horreur', 27], ['Ficção científica', 878],
    ['Oorlog', 10752], ['Fantascienza', 878],
  ])('resolves %s', (name, id) => {
    expect(genreIdForName(name)).toBe(id);
  });

  test.each(['Tegneserie', 'Anime', '', null, undefined, 42, {}])('leaves %p unresolved', (name) => {
    expect(genreIdForName(name)).toBeNull();
  });
});

describe('tmdbGenreIds', () => {
  test('reads the ID list from TMDB details', () => {
    expect(tmdbGenreIds({ genres: [{ id: 16, name: 'Animation' }, { id: 10762, name: 'Kids' }] })).toEqual([16, 10762]);
    expect(tmdbGenreIds({ genres: [] })).toEqual([]);
    expect(tmdbGenreIds({ genre_ids: [16, 16, 35] })).toEqual([16, 35]);
  });

  test('an answer without a usable genre list is absent, not empty', () => {
    expect(tmdbGenreIds({})).toBeNull();
    expect(tmdbGenreIds({ genres: ['Animation'] })).toBeNull();
    expect(tmdbGenreIds({ genres: [{ id: 'x' }] })).toBeNull();
  });

  test('keeps a genre TMDB adds later', () => {
    expect(normalizeGenreIds([16, 424242])).toEqual([16, 424242]);
  });

  test.each([[[0]], [[-1]], [[1.5]], [['16']], ['16'], [null], [Array.from({ length: 65 }, (_, i) => i + 1)]])(
    'rejects %p', (value) => {
      expect(normalizeGenreIds(value)).toBeNull();
    });
});

describe('compareGenreTerm', () => {
  test('matches the exact name first, whatever the language', () => {
    expect(compare('Tegneserie', { media_type: 'movie', genres: ['tegneserie'] })).toBe(MATCH);
  });

  test('matches a localised TMDB answer by ID', () => {
    const item = { media_type: 'movie', genres: ['Komödie', 'Animasjon'], genre_ids: [35, 16] };
    expect(compare('Comedy', item)).toBe(MATCH);
    expect(compare('Animation', item)).toBe(MATCH);
    expect(compare('Horror', item)).toBe(NONE);
  });

  test('matches names from two sources that spell a genre differently', () => {
    expect(compare('Sci-Fi', { media_type: 'movie', genres: ['Science Fiction'] })).toBe(MATCH);
  });

  test('a combined TV genre is wider than a rule that names one part', () => {
    const show = { media_type: 'tv', genres: ['Sci-Fi & Fantasy'], genre_ids: [10765] };
    expect(compare('Fantasy', show)).toBe(WIDER);
    expect(compare('Science Fiction', show)).toBe(WIDER);
    expect(compare('Sci-Fi & Fantasy', show)).toBe(MATCH);
    expect(compare('Drama', show)).toBe(NONE);
  });

  test('a rule naming the combined genre covers a film with one part', () => {
    const film = { media_type: 'movie', genres: ['Fantasy'], genre_ids: [14] };
    expect(compare('Sci-Fi & Fantasy', film)).toBe(MATCH);
    expect(compare('Action & Adventure', film)).toBe(NONE);
  });

  test('a genre TMDB never gives this media type cannot be checked', () => {
    const show = { media_type: 'tv', genres: ['Drama'], genre_ids: [18] };
    expect(compare('Horror', show)).toBe(NOT_CHECKABLE);
    expect(compare('Kids', { media_type: 'movie', genres: ['Family'], genre_ids: [10751] })).toBe(NOT_CHECKABLE);
  });

  test('a media server that does name it still matches', () => {
    expect(compare('Horror', { media_type: 'tv', genres: ['Horror', 'Drama'] })).toBe(MATCH);
  });

  test('a name nobody recognises cannot be checked, rather than counting as a mismatch', () => {
    expect(compare('Tegneserie', { media_type: 'movie', genres: ['Drama'], genre_ids: [18] })).toBe(NOT_RECOGNIZED);
  });

  test('an item with an unreadable genre name is unknown for other genres', () => {
    expect(compare('Horror', { media_type: 'movie', genres: ['Drama', 'Skrekk'] })).toBe(UNKNOWN);
    expect(compare('Drama', { media_type: 'movie', genres: ['Drama', 'Skrekk'] })).toBe(MATCH);
  });

  test('no genres at all is unknown', () => {
    expect(compare('Horror', { media_type: 'movie', genres: [] })).toBe(UNKNOWN);
    expect(compare('Horror', { media_type: 'movie' })).toBe(UNKNOWN);
  });

  test('an item without a media type is compared against both lists', () => {
    expect(compare('Horror', { genres: ['Comedy'] })).toBe(NONE);
    expect(compare('Kids', { genres: ['Comedy'] })).toBe(NONE);
  });
});

describe('genre checks for the policy editor', () => {
  test('describes what can be checked per media type', () => {
    expect(describeGenreCheck('Horror', 'movie')).toEqual({ genre: 'Horror', statusId: GENRE_CHECK_STATUS_IDS.CHECKABLE, widerGenre: null });
    expect(describeGenreCheck('Horror', 'tv')).toEqual({ genre: 'Horror', statusId: GENRE_CHECK_STATUS_IDS.NOT_CHECKABLE, widerGenre: null });
    expect(describeGenreCheck('Fantasy', 'tv')).toEqual({ genre: 'Fantasy', statusId: GENRE_CHECK_STATUS_IDS.WIDER_ONLY, widerGenre: 'Sci-Fi & Fantasy' });
    expect(describeGenreCheck('Tegneserie', 'tv').statusId).toBe(GENRE_CHECK_STATUS_IDS.NOT_RECOGNIZED);
    expect(isGenreTermCheckable('Fantasy', 'tv')).toBe(true);
    expect(isGenreTermCheckable('Horror', 'tv')).toBe(false);
  });
});

describe('carryGenreIds', () => {
  test('keeps only a usable list', () => {
    expect(carryGenreIds({ genre_ids: [16] })).toEqual({ genre_ids: [16] });
    expect(carryGenreIds({ genre_ids: [] })).toEqual({ genre_ids: [] });
    expect(carryGenreIds({ genre_ids: 'bad' })).toEqual({});
    expect(carryGenreIds(null)).toEqual({});
  });
});

describe('readCatalogueGenres', () => {
  const read = (item, mediaType) => readCatalogueGenres(item, mediaType);

  test("uses TMDB's own list when it is known, even an empty one", () => {
    expect(read({ genres: ['Tegneserie'], genre_ids: [16, 10762] }, 'tv')).toEqual({ ids: [16, 10762], complete: true, fromCatalogue: true });
    expect(read({ genres: ['Comedy'], genre_ids: [] }, 'movie')).toEqual({ ids: [], complete: true, fromCatalogue: true });
  });

  test('reads names in any listed language', () => {
    expect(read({ genres: ['Komödie', 'Drama'] }, 'movie')).toEqual({ ids: [35, 18], complete: true, fromCatalogue: false });
  });

  test('turns a name into the genre TMDB uses for the media type', () => {
    expect(read({ genres: ['Action', 'Adventure', 'Fantasy'] }, 'tv').ids).toEqual([10759, 10765]);
    expect(read({ genres: ['Action', 'Adventure', 'Fantasy'] }, 'movie').ids).toEqual([28, 12, 14]);
  });

  test('a genre TMDB never gives to the media type adds nothing and leaves nothing open', () => {
    expect(read({ genres: ['Romance', 'Drama'] }, 'tv')).toEqual({ ids: [18], complete: true, fromCatalogue: false });
  });

  test.each([
    ['an unknown name', ['Comedy', 'Tegneserie'], [35]],
    ['a combined name for a film', ['Comedy', 'Sci-Fi & Fantasy'], [35]],
  ])('%s leaves the list open', (_, genres, ids) => {
    expect(read({ genres }, 'movie')).toEqual({ ids, complete: false, fromCatalogue: false });
  });

  test('no names at all is an empty list', () => {
    expect(read({}, 'movie')).toEqual({ ids: [], complete: true, fromCatalogue: false });
  });
});