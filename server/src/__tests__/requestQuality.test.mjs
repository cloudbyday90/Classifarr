/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import { parseOverseerrPayload } from '../services/classificationMetadataServiceShared.mjs';
import { planRequestIdentityRepair } from '../services/queueIdentityRepairPayload.mjs';
import { buildRetryPayload } from '../utils/classificationRetryPayloads.mjs';
import { readRequestQuality } from '../utils/requestQuality.mjs';

/** As Overseerr, Jellyseerr and Seerr write them. A change there must fail here, not send a 4K request elsewhere. */
const REQUEST_EVENTS = [
  ['New Movie Request', 'New 4K Movie Request'],
  ['New Series Request', 'New 4K Series Request'],
  ...['Approved', 'Automatically Approved', 'Automatically Submitted', 'Declined', 'Failed', 'Now Available'].flatMap(outcome => [
    [`Movie Request ${outcome}`, `4K Movie Request ${outcome}`],
    [`Series Request ${outcome}`, `4K Series Request ${outcome}`],
  ]),
];

describe('whether a request is for 4K', () => {
  test.each(REQUEST_EVENTS)('is read from "%s" and "%s"', (standard, uhd) => {
    expect(readRequestQuality({ event: standard })).toBe('standard');
    expect(readRequestQuality({ event: uhd })).toBe('4k');
  });

  test.each([
    'New Movie Issue Reported', 'Movie Issue Resolved', 'Movie Now Available', '4K Movie Now Available', 'Test Notification',
    'New UHD Movie Request', 'New Movie Request (4K)', 'Movie Request', 'Request', 'new movie request', 'Neue Filmanfrage', '', '   ', 7, null, {}, ['New Movie Request'],
  ])('is not known from %j', (event) => {
    expect(readRequestQuality({ event })).toBe('unknown');
  });

  test('is not known without the line of the event, and never read from the state of the title', () => {
    expect(readRequestQuality({})).toBe('unknown');
    expect(readRequestQuality({ media: { status4k: 'PENDING' }, media_status_4k: 'PENDING' })).toBe('unknown');
    expect(readRequestQuality({ event: 'New Movie Request', media: { status4k: 'PENDING' }, media_status_4k: 'PENDING' })).toBe('standard');
  });

  test('is taken from the flag of the payload before the event', () => {
    for (const flag of [true, 'true']) {
      expect(readRequestQuality({ is_4k: flag, event: 'New Movie Request' })).toBe('4k');
      expect(readRequestQuality({ request: { is4k: flag } })).toBe('4k');
    }
    // Templates without the flag are stored with "false", which does not say that the request is a standard one.
    expect(readRequestQuality({ is_4k: false, event: 'New 4K Movie Request' })).toBe('4k');
    expect(readRequestQuality({ is_4k: false })).toBe('unknown');
  });

  test('is taken from the saved value before anything else, when that is a valid one', () => {
    expect(readRequestQuality({ request_quality: 'standard', is_4k: true, event: 'New 4K Movie Request' })).toBe('standard');
    expect(readRequestQuality({ request_quality: 'UHD', event: 'New 4K Movie Request' })).toBe('4k');
    expect(readRequestQuality({ request_quality: { quality: '4k' } })).toBe('unknown');
  });

  test('is part of a parsed request', () => {
    const media = { media_type: 'movie', tmdbId: 7 };
    expect(parseOverseerrPayload({ event: 'New 4K Movie Request', media }).requestQuality).toBe('4k');
    expect(parseOverseerrPayload({ media }).requestQuality).toBe('unknown');
  });
});

describe('a request that is saved and run again', () => {
  const item = { title: 'Invented', media_type: 'movie', tmdb_id: 7 };

  test.each(['4k', 'standard'])('is still for %s', (quality) => {
    let metadata = { request: { quality } };
    for (let attempt = 0; attempt < 2; attempt++) {
      const retry = buildRetryPayload(item, metadata, 1);
      expect(retry.request_quality).toBe(quality);
      expect(retry).not.toHaveProperty('request');
      metadata = { request: { quality: parseOverseerrPayload(retry).requestQuality } };
    }
  });

  test.each([undefined, {}, { request: null }, { request: 'text' }, { request: {} }, { request: { quality: 'unknown' } }, { request: { quality: 'other' } }])(
    'stays unknown when it was saved with %j', (metadata) => {
      const retry = buildRetryPayload(item, metadata, 1);
      expect(retry).not.toHaveProperty('request_quality');
      expect(parseOverseerrPayload(retry).requestQuality).toBe('unknown');
    });

  test('keeps its quality when the identity of the title is repaired', () => {
    const { payload } = planRequestIdentityRepair({ media_type: 'movie', tmdb_id: 7, request_quality: '4k' }, 7, { tmdbId: 9, mediaType: 'movie' }, 'receipt');
    expect(payload).toMatchObject({ tmdb_id: 9, request_quality: '4k' });
    expect(parseOverseerrPayload(payload)).toMatchObject({ tmdbId: 9, requestQuality: '4k' });
  });
});
