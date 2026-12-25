/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import { CONTENTS_FIELDS, projectLibraryContents, projectRequestContents } from '../../services/libraryContentsProjection.mjs';
import { GENERATED_SETUPS, toLibraryRow, toRequestMetadata } from '../fixtures/generatedInstallations.mjs';

const row = (change = {}, observation = {}) => ({
  media_type: 'movie', tmdb_id: 7, year: 1994, genres: ['Comedy'], studio: 'Studio One', content_rating: 'PG-13',
  metadata: { inventory_tmdb: { version: 1, tmdb_id: 7, media_type: 'movie', keywords: ['Road Trip'], original_language: 'en',
    production_companies: [{ id: 1, name: 'Studio One' }, { id: 2, name: 'Studio Two' }], genre_ids: [35, 18], ...observation } },
  ...change,
});
const request = (change = {}) => ({
  media_type: 'movie', tmdb_id: 7, year: '1994', genres: ['Comedy', 'Drama'], genre_ids: [35, 18], keywords: ['Road Trip'],
  production_companies: [{ id: 2, name: 'Studio Two' }, { id: 1, name: 'Studio One' }], original_language: 'en',
  certification: 'PG-13', certification_country: 'US', ...change,
});

test('a library item and a request for the same title become the same fields', () => {
  const expected = { mediaType: 'movie', genres: [18, 35], genresFrom: 'catalogue', studio: ['studio one', 'studio two'],
    rating: 'US/PG-13', keywords: ['road trip'], language: 'en', decade: '1990', category: [], failed: [] };
  expect(projectLibraryContents(row())).toEqual(expected);
  expect(projectRequestContents(request())).toEqual(expected);
});

test('every generated title projects to the same fields from both sides', () => {
  for (const title of GENERATED_SETUPS.different_contents(3).titles) {
    expect(projectRequestContents(toRequestMetadata(title))).toEqual(projectLibraryContents(toLibraryRow(title, 1)));
  }
});

test('an item that shows nothing has no values and does not throw', () => {
  const empty = { genres: [], studio: [], rating: null, keywords: [], language: null, decade: null, category: [] };
  const nothing = projectLibraryContents({ media_type: 'tv', tmdb_id: null });
  expect(nothing).toMatchObject(empty);
  expect(Object.keys(empty)).toEqual(CONTENTS_FIELDS);
  expect(projectRequestContents({ media_type: 'tv' })).toMatchObject({ ...empty, failed: [] });
});

test('TMDB facts stored for another title are not used', () => {
  expect(projectLibraryContents(row({}, { tmdb_id: 8 }))).toMatchObject({
    genres: [35], genresFrom: 'names', studio: ['studio one'], keywords: [], language: null });
});

describe('studio', () => {
  test("the media server's single name stands in until TMDB has been asked", () => {
    expect(projectLibraryContents(row({ metadata: {} })).studio).toEqual(['studio one']);
    expect(projectRequestContents(request({ production_companies: undefined, studio: 'Studio One' })).studio).toEqual(['studio one']);
  });

  test('an empty TMDB list means that there is no company', () => {
    expect(projectLibraryContents(row({}, { production_companies: [] })).studio).toEqual([]);
  });
});

describe('rating', () => {
  const library = (content_rating, options) => projectLibraryContents(row({ content_rating }), options).rating;
  const requested = (certification, certification_country, options) =>
    projectRequestContents(request({ certification, certification_country }), options).rating;

  test.each(['de/16', 'DE-16', 'FSK 16', 'FSK-16'])('%s carries its own country', (rating) => {
    expect(library(rating)).toBe('DE/16');
    expect(library(rating, { ratingCountry: 'US' })).toBe('DE/16');
  });

  test('a rating without a country is read as a US one first', () => {
    expect(library('PG-13', { ratingCountry: 'DE' })).toBe('US/PG-13');
    expect(requested('TV-MA', undefined, { ratingCountry: 'DE' })).toBe('US/TV-MA');
  });

  test("then in the installation's own country", () => {
    expect(library('16', { ratingCountry: 'DE' })).toBe('DE/16');
    expect(library('12A', { ratingCountry: 'GB' })).toBe('GB/12A');
    expect(requested('16', undefined, { ratingCountry: 'DE' })).toBe('DE/16');
    expect(requested('16', 'NL', { ratingCountry: 'DE' })).toBe('NL/16');
  });

  test.each([['16', 'US'], ['16', null], ['NR', 'US'], ['Not Rated', 'DE'], ['Unheard of', 'DE'], [null, 'US'], ['', 'US']])(
    '%p on an installation that uses %p ratings is unknown', (rating, ratingCountry) => {
      expect(library(rating, { ratingCountry })).toBeNull();
      expect(requested(rating, undefined, { ratingCountry })).toBeNull();
    });

  test('two ratings that contradict each other are unknown', () => {
    expect(projectRequestContents(request({ content_rating: 'R' })).rating).toBeNull();
  });
});

describe('category', () => {
  const detections = [{ type: 'category-b', strength: 'strong' }, { type: 'category-c', strength: 'supporting' }, { type: 'category-a', strength: 'strong' }];

  test('uses the strong categories of both sides', () => {
    expect(projectLibraryContents(row({ metadata: { content_categories: { version: 1, detections } } })).category)
      .toEqual(['category-a', 'category-b']);
    expect(projectRequestContents(request({ contentAnalysis: { status: 'detected', detections } })).category)
      .toEqual(['category-a', 'category-b']);
  });

  test('a record of another version is not read', () => {
    expect(projectLibraryContents(row({ metadata: { content_categories: { version: 2, detections } } })).category).toEqual([]);
  });

  test('a detection that failed is not the same as finding nothing', () => {
    expect(projectRequestContents(request({ contentAnalysis: { analyzed: false, status: 'error' } }))).toMatchObject({ category: [], failed: ['category'] });
    expect(projectRequestContents(request({ contentAnalysis: { analyzed: true, status: 'none', detections: [] } }))).toMatchObject({ category: [], failed: [] });
  });
});

test.each([[1999, '1990'], ['2000', '2000'], [null, null], ['soon', null], [0, null], [1994.5, null]])('year %p gives decade %p', (year, decade) => {
  expect(projectLibraryContents(row({ year })).decade).toBe(decade);
  expect(projectRequestContents(request({ year })).decade).toBe(decade);
});
