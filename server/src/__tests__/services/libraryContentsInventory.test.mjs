/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import { CORRECTED_AWAY_SQL, LIBRARY_CONTENTS_ITEMS_SQL, UNREVIEWED_PLACEMENTS_SQL, groupSameTitles, readLibraryContentsInventory,
} from '../../services/libraryContentsInventory.mjs';
import { learnLibraryContents } from '../../services/libraryContentsProfiles.mjs';
import { projectLibraryContents } from '../../services/libraryContentsProjection.mjs';

const item = (id, libraryId, extra = {}) => ({ position: id, library_id: libraryId, media_type: 'movie', tmdb_id: 1000 + id, imdb_id: null,
  tvdb_id: null, media_server_id: 1, external_id: `item-${id}`, genres: ['Drama'], studio: 'Studio', content_rating: 'PG', year: 1999,
  metadata: {}, overview: `Story ${id}`, ...extra });

/** Answers like the database: pages by position, items by library. */
function createClient({ items = [], unreviewed = [], corrected = [], libraryIds = [1, 2], ratingCountry = null } = {}) {
  const statements = [];
  const page = (rows, [position, limit]) => ({ rows: rows.filter(row => row.position > position).slice(0, limit) });
  return { statements, async query(sql, values) {
    statements.push(sql);
    if (sql === LIBRARY_CONTENTS_ITEMS_SQL) return page(items.filter(row => row.library_id === values[2] || row.in === values[2]), values);
    if (sql === UNREVIEWED_PLACEMENTS_SQL) return page(unreviewed, values);
    if (sql === CORRECTED_AWAY_SQL) return page(corrected, values);
    if (sql.includes('FROM settings')) return { rows: ratingCountry ? [{ value: ratingCountry }] : [] };
    if (sql.includes('FROM libraries')) return { rows: libraryIds.map(id => ({ id })) };
    throw new Error('unexpected statement');
  } };
}
const read = (data, options = {}) => readLibraryContentsInventory(createClient(data), { mediaType: 'movie', ...options });

describe('readLibraryContentsInventory', () => {
  test('describes every item in the fields of the score, without its title or description', async () => {
    const row = item(1, 2, { imdb_id: 'tt0000001', tvdb_id: 7, title: 'PRIVATE TITLE', overview: 'PRIVATE STORY' });
    const inventory = await read({ items: [row], ratingCountry: 'DE' });
    expect(inventory).toEqual({
      libraryIds: [1, 2], ratingCountry: 'DE', revision: expect.stringMatching(/^[a-f0-9]{64}$/),
      entries: [{ key: 'movie:1001', libraryId: 2, contents: projectLibraryContents(row, { ratingCountry: 'DE' }),
        descriptionHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        identity: { imdbId: 'tt0000001', tvdbId: 7, sourceKey: expect.stringMatching(/^source:/) } }],
    });
    expect(JSON.stringify(inventory)).not.toContain('PRIVATE');
  });

  test('an item without a TMDB ID is known by its place on the media server, one without a description has no hash', async () => {
    const { entries } = await read({ items: [item(1, 1, { tmdb_id: null, overview: ' ' })] });
    expect(entries).toMatchObject([{ key: expect.stringMatching(/^source:[a-f0-9]{64}$/), descriptionHash: null }]);
    expect(entries[0].key).toBe(entries[0].identity.sourceKey);
  });

  test('a caller sees the stored row behind each entry, and behind nothing that is left out', async () => {
    const items = [item(1, 1, { title: 'Stored name' }), item(2, 1), { position: 3, library_id: null, in: 1 }], seen = [];
    const { entries } = await read({ items, unreviewed: [{ position: '1', library_id: 1, tmdb_id: 1002 }] },
      { onItem: (row, entry) => seen.push([row.title, entry]) });
    expect(seen).toEqual([['Stored name', entries[0]]]);
  });

  test('reads every page, and skips rows the database marks as left out', async () => {
    const items = Array.from({ length: 1201 }, (_, index) => item(index + 1, 1));
    items[499] = { position: 500, library_id: null, in: 1 };
    const { entries } = await read({ items });
    expect(entries).toHaveLength(1200);
    expect(new Set(entries.map(({ key }) => key)).size).toBe(1200);
  });

  test('leaves out what Classifarr placed itself, in that library only and under any ID of the title', async () => {
    const items = [item(1, 1), item(2, 1, { tmdb_id: null, imdb_id: 'tt0000002' }), item(3, 1, { tmdb_id: null, tvdb_id: 3 }),
      item(4, 1), item(5, 2, { tmdb_id: 1001 })];
    const unreviewed = [{ position: '10', library_id: 1, tmdb_id: 1001 },
      { position: '11', library_id: 1, tmdb_id: 5002, imdb_id: 'tt0000002' }, { position: '12', library_id: 1, tmdb_id: 5003, tvdb_id: '3' }];
    const { entries } = await read({ items, unreviewed });
    expect(entries.map(({ key, libraryId }) => [key, libraryId])).toEqual([['movie:1004', 1], ['movie:1001', 2]]);
  });

  test('leaves a title out of the library that an operator moved it away from', async () => {
    const corrected = [{ position: 1001, tmdb_id: 1001, library_id: 1, corrected_library_id: 2 },
      { position: 1002, tmdb_id: 1002, library_id: 1, corrected_library_id: 1 }];
    const { entries } = await read({ items: [item(1, 1), item(2, 1), item(3, 2, { tmdb_id: 1001 })], corrected });
    expect(entries.map(({ key, libraryId }) => [key, libraryId])).toEqual([['movie:1002', 1], ['movie:1001', 2]]);
  });

  test('the revision changes with every input and with nothing else', async () => {
    const base = { items: [item(1, 1), item(2, 2)] };
    const revision = async data => (await read({ ...base, ...data })).revision;
    const same = await revision({});
    expect(await revision({ items: [item(1, 1, { title: 'Another name' }), item(2, 2)] })).toBe(same);
    const changes = [{ libraryIds: [1, 2, 3] }, { ratingCountry: 'DE' }, { items: [item(1, 1)] },
      { items: [item(1, 1, { genres: ['Comedy'] }), item(2, 2)] }, { items: [item(1, 1, { overview: 'Another story' }), item(2, 2)] },
      { items: [item(1, 1, { imdb_id: 'tt0000009' }), item(2, 2)] }, { items: [item(1, 2), item(2, 2)] },
      { unreviewed: [{ position: '1', library_id: 1, tmdb_id: 1001 }] }];
    const revisions = await Promise.all(changes.map(revision));
    expect(new Set([same, ...revisions]).size).toBe(changes.length + 1);
  });

  test('stops one page past the limit of the learner, which then reports it', async () => {
    const items = Array.from({ length: 51_200 }, (_, index) => item(index + 1, 1));
    const { entries } = await read({ items });
    expect(entries).toHaveLength(50_500);
    expect(learnLibraryContents({ entries, libraryIds: [1, 2], mediaType: 'movie' })).toMatchObject({ status: 'over_limit' });
  });

  test('stops between pages when it is cancelled', async () => {
    const controller = new AbortController();
    const client = createClient({ items: Array.from({ length: 1200 }, (_, index) => item(index + 1, 1)) });
    const query = client.query;
    client.query = async (sql, values) => {
      if (sql === LIBRARY_CONTENTS_ITEMS_SQL && values[0] > 0) controller.abort();
      return query(sql, values);
    };
    await expect(readLibraryContentsInventory(client, { mediaType: 'movie', signal: controller.signal })).rejects.toThrow(/abort/i);
    expect(client.statements.filter(sql => sql === LIBRARY_CONTENTS_ITEMS_SQL)).toHaveLength(2);
  });
});

describe('groupSameTitles', () => {
  const entry = (key, identity = {}) => ({ key, identity: { imdbId: null, tvdbId: null, sourceKey: null, ...identity } });
  const groupsOf = (entries) => {
    const groups = groupSameTitles(entries);
    return entries.map(({ key }) => [...groups].filter(([, group]) => group === groups.get(key)).map(([other]) => other).sort());
  };

  test('titles without a shared ID stay apart', () => {
    expect(groupsOf([entry('movie:1', { imdbId: 'tt1' }), entry('movie:2', { imdbId: 'tt2' }), entry('source:a')]))
      .toEqual([['movie:1'], ['movie:2'], ['source:a']]);
  });

  test('copies under other IDs are found, also through a third copy', () => {
    const all = ['movie:1', 'source:a', 'source:b'];
    expect(groupsOf([entry('source:a', { imdbId: 'tt1', tvdbId: 5 }), entry('movie:1', { imdbId: 'tt1' }),
      entry('source:b', { tvdbId: 5 }), entry('movie:9')])).toEqual([all, all, all, ['movie:9']]);
  });

  test('a request finds its own copies', () => {
    const groups = groupSameTitles([entry('source:a'), entry('movie:2'), entry('movie:3', { sourceKey: 'source:a' })]);
    expect(groups.get('source:a')).toBe(groups.get('movie:3'));
    expect(groups.get('movie:2')).not.toBe(groups.get('movie:3'));
  });
});
