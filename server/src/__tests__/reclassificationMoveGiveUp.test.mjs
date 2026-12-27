/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest, beforeEach, describe, expect, test } from '@jest/globals';
import { observeMove } from '../services/reclassificationMoveGiveUp.mjs';
import { createTitleMoveAdapter } from '../services/reclassificationService.mjs';

const plan = { mediaType: 'movie', configId: 5, remoteId: 2, providerId: 123, oldPath: '/arr/old/item', newPath: '/arr/new/item',
  localOldPath: '/media/old/item', localNewPath: '/media/new/item' };
const title = { id: 2, tmdbId: 123, tvdbId: 456, path: '/arr/old/item' };
const failure = code => Object.assign(new Error('synthetic'), { code });
const never = () => new Promise(() => {});
let lstat, readRemote;
beforeEach(() => {
  lstat = jest.fn(async () => ({}));
  readRemote = jest.fn(async () => ({ ...title }));
});
const observe = (over = {}) => observeMove({ ...plan, ...over }, { readRemote, lstat, folderTimeoutMs: 20, arrTimeoutMs: 20 });

describe('the folders', () => {
  test('are looked at once each, under the paths that Classifarr uses', async () => {
    await expect(observe()).resolves.toEqual({ oldFolder: 'present', newFolder: 'present', arr: 'old_folder' });
    expect(lstat.mock.calls).toEqual([['/media/old/item'], ['/media/new/item']]);
  });
  test.each([
    ['absent', async () => { throw failure('ENOENT'); }], ['unknown', async () => { throw failure('EACCES'); }],
    ['unknown', async () => { throw failure('EIO'); }], ['unknown', () => { throw new TypeError('no path'); }], ['unknown', never],
  ])('are %s when only one of them can be seen', async (seen, look) => {
    lstat.mockImplementation(async folder => (folder === '/media/new/item' ? look() : {}));
    await expect(observe()).resolves.toMatchObject({ oldFolder: 'present', newFolder: seen });
    lstat.mockImplementation(async folder => (folder === '/media/old/item' ? look() : {}));
    await expect(observe()).resolves.toMatchObject({ oldFolder: seen, newFolder: 'present' });
  });
});

describe('Radarr and Sonarr', () => {
  test.each([
    ['old_folder', { ...title }], ['old_folder', { ...title, path: '/arr/old/item/' }], ['new_folder', { ...title, path: '/arr/new/item' }],
    ['other_folder', { ...title, path: '/arr/third/item' }], ['not_found', null], ['not_found', { ...title, tmdbId: 999 }],
    ['unknown', undefined], ['unknown', { ...title, id: 3 }], ['unknown', { ...title, path: null }], ['unknown', { id: 2 }], ['unknown', '<html>'],
  ])('are %s for %j', async (arr, answer) => {
    readRemote.mockResolvedValue(answer);
    await expect(observe()).resolves.toEqual({ oldFolder: 'present', newFolder: 'present', arr });
  });
  test.each([['fails', async () => { throw new Error('offline'); }], ['never answers', never]])('are unknown when the request %s', async (_name, answer) => {
    readRemote.mockImplementation(answer);
    await expect(observe()).resolves.toMatchObject({ arr: 'unknown', oldFolder: 'present' });
  });
  test('a show is recognised by its TVDB ID', async () => {
    await expect(observe({ mediaType: 'tv', providerId: 456 })).resolves.toMatchObject({ arr: 'old_folder' });
    await expect(observe({ mediaType: 'tv', providerId: 123 })).resolves.toMatchObject({ arr: 'not_found' });
  });
});

describe('the look of the move adapter', () => {
  const service = () => ({ buildUrl: () => 'http://arr.invalid', getMovieById: jest.fn(async () => ({ ...title })), getSeriesById: jest.fn(async () => ({ ...title })),
    updateMoviePath: jest.fn(), updateSeriesPath: jest.fn() });

  test.each(['movie', 'tv'])('asks the instance of the plan for the %s and writes nothing', async (mediaType) => {
    const radarr = service(), sonarr = service(), files = { moveFolder: jest.fn(), translatePath: jest.fn() };
    const database = { query: jest.fn(async () => ({ rows: [{ id: 5, api_key: 'synthetic' }] })) };
    const adapter = createTitleMoveAdapter({ database, radarr, sonarr, files });
    await expect(adapter.observe({ ...plan, mediaType, providerId: mediaType === 'movie' ? 123 : 456 })).resolves.toMatchObject({ arr: 'old_folder' });
    const [asked, other] = mediaType === 'movie' ? [radarr.getMovieById, sonarr.getSeriesById] : [sonarr.getSeriesById, radarr.getMovieById];
    expect(asked.mock.calls).toEqual([['http://arr.invalid', 'synthetic', 2]]);
    expect(other).not.toHaveBeenCalled();
    expect(database.query.mock.calls).toEqual([[expect.stringMatching(new RegExp(`^SELECT \\* FROM ${mediaType === 'movie' ? 'radarr' : 'sonarr'}_config .+ is_active IS TRUE$`)), [5]]]);
    for (const write of [radarr.updateMoviePath, sonarr.updateSeriesPath, files.moveFolder]) expect(write).not.toHaveBeenCalled();
  });
  test('does not know where the title is without an active connection', async () => {
    const adapter = createTitleMoveAdapter({ database: { query: async () => ({ rows: [] }) }, radarr: service(), sonarr: service() });
    await expect(adapter.observe(plan)).resolves.toMatchObject({ arr: 'unknown' });
  });
});
