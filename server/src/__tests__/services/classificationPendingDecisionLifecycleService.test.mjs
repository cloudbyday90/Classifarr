/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 */

import { describe, expect, jest, test } from '@jest/globals';

import {
  buildPendingDecisionIdentity,
  ClassificationPendingDecisionLifecycleService,
  readSavedDecisionIdentity,
  resolvePendingDecisionIdentity,
} from '../../services/classificationPendingDecisionLifecycleService.mjs';

describe('buildPendingDecisionIdentity', () => {
  test('uses TMDB identity before every weaker form', () => {
    expect(buildPendingDecisionIdentity({
      metadata: { media_item_id: 42 },
      tmdbId: 15030,
      mediaType: 'movie',
      title: 'Deep Water',
      year: 2006,
    })).toEqual({
      version: 'classification.pending_decision_identity.v1',
      key: 'tmdb:movie:15030',
      kind: 'tmdb',
    });
  });

  test('does not merge title-only records', () => {
    expect(buildPendingDecisionIdentity({
      mediaType: 'movie',
      title: 'Deep Water',
      year: 2006,
    })).toBeNull();
  });

  test('scopes opaque media-server item IDs before using them as an identity', () => {
    expect(buildPendingDecisionIdentity({
      metadata: {
        media_server_id: 'jellyfin-primary',
        media_item_id: '97e46e71814b4ed3a56484e2822f0fb4',
      },
      mediaType: 'movie',
    })).toMatchObject({
      key: 'media_server_item:movie:jellyfin-primary:97e46e71814b4ed3a56484e2822f0fb4',
      kind: 'media_server_item',
    });

    expect(buildPendingDecisionIdentity({
      metadata: { media_item_id: 'shared-item-id' },
      mediaType: 'movie',
    })).toBeNull();
  });
});

describe('the question of a request for 4K', () => {
  const request = (quality, change = {}) => ({ metadata: { tmdb_id: 15030, media_type: 'movie', request: { quality }, ...change } });
  const databaseWith = answer => ({ withTransaction: jest.fn(async read => read({ query: jest.fn(async () => { if (answer instanceof Error) throw answer; return { rows: [answer] }; }) })) });
  const keyOf = async (answer, input) => (await resolvePendingDecisionIdentity(databaseWith(answer), input))?.key;

  test('is its own only where a rule goes by the quality', async () => {
    expect(await keyOf({ found: true }, request('4k'))).toBe('tmdb:movie:15030:4k');
    expect(await keyOf({ found: false }, request('4k'))).toBe('tmdb:movie:15030');
  });

  test('is its own when nobody can read the rules, so that none is replaced by mistake', async () => {
    expect(await keyOf(new Error('connection lost'), request('4k'))).toBe('tmdb:movie:15030:4k');
  });

  test('nothing is read for any other request, or for one without a TMDB ID', async () => {
    const database = databaseWith({ found: true });
    for (const input of [request('standard'), request('unknown'), { metadata: { tmdb_id: 15030, media_type: 'movie' } }, request('4k', { tmdb_id: null, title: 'Invented title' })]) {
      expect(await resolvePendingDecisionIdentity(database, input)).toEqual(buildPendingDecisionIdentity(input));
      expect(await readSavedDecisionIdentity(database, { classificationId: 41, ...input })).toEqual(buildPendingDecisionIdentity(input));
    }
    expect(database.withTransaction).not.toHaveBeenCalled();
  });

  test('keeps the key that it was saved with, whatever the rules are now', async () => {
    const saved = key => readSavedDecisionIdentity(databaseWith({ pending_identity_key: key }), { classificationId: 41, ...request('4k') });
    expect((await saved('tmdb:movie:15030:4k')).key).toBe('tmdb:movie:15030:4k');
    expect((await saved('tmdb:movie:15030')).key).toBe('tmdb:movie:15030');
  });
});

describe('ClassificationPendingDecisionLifecycleService', () => {
  test('supersedes active predecessors while retaining their historical rows', async () => {
    const query = jest.fn()
      .mockResolvedValueOnce({ rows: [{ acquired: true }] })
      .mockResolvedValueOnce({ rows: [{ id: 41 }, { id: 40 }] })
      .mockResolvedValueOnce({ rowCount: 2 })
      .mockResolvedValueOnce({ rowCount: 2 })
      .mockResolvedValueOnce({ rowCount: 2 });
    const client = { query };
    const database = {
      withTransaction: async (fn) => fn(client),
    };
    const service = new ClassificationPendingDecisionLifecycleService({ db: database });
    const insert = jest.fn().mockResolvedValue(42);

    await expect(service.persist({
      status: 'awaiting_decision',
      identity: { key: 'tmdb:movie:15030' },
      insert,
    })).resolves.toEqual({
      classificationId: 42,
      supersededClassificationIds: [41, 40],
    });

    expect(insert).toHaveBeenCalledWith(client, [41, 40]);
    expect(query.mock.calls[2][0]).toContain("SET status = 'reclassified'");
    expect(query.mock.calls[3][0]).toContain('UPDATE app_notifications');
    expect(query.mock.calls[3][0]).toContain("ltrim(data->>'classificationId', '0') COLLATE \"C\"");
    expect(query.mock.calls[3][0]).toContain('ANY($1::text[])');
    expect(query.mock.calls[3][1]).toEqual([[41, 40]]);
    expect(query.mock.calls[4][0]).toContain("'superseded_by_classification_id'");
    expect(query.mock.calls[4][0]).toContain("'version', $2::text");
    expect(query.mock.calls[4][0]).toContain("'superseded_by_classification_id', $3::jsonb");
    expect(query.mock.calls[4][1]).toEqual([
      [41, 40],
      'classification.pending_decision_identity.v1',
      JSON.stringify(42),
    ]);
  });

  test('leaves completed records outside the pending decision invariant', async () => {
    const insert = jest.fn().mockResolvedValue(70);
    const service = new ClassificationPendingDecisionLifecycleService({ db: {} });

    await expect(service.persist({
      status: 'completed',
      identity: { key: 'tmdb:movie:15030' },
      insert,
    })).resolves.toEqual({
      classificationId: 70,
      supersededClassificationIds: [],
    });
    expect(insert).toHaveBeenCalledWith(null, []);
  });
});
