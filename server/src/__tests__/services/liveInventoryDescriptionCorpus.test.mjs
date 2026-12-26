/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, jest, test } from '@jest/globals';
import { LIVE_INVENTORY_DESCRIPTION_CORPUS_SQL, readLiveInventoryDescriptionCorpus } from '../../services/liveInventoryDescriptionCorpus.mjs';
import { buildInventoryDescriptionCorpusSql, INVENTORY_DESCRIPTION_CORPUS_SQL,
  INVENTORY_DESCRIPTION_PAGE_END_SQL } from '../../services/inventoryDescriptionCorpus.mjs';
import { SOURCE_CONFLICT_AUTHORITY_RETENTION_DAYS } from '../../services/sourceConflictAuthorityGuard.mjs';

const request = { key: 'movie:90', mediaType: 'movie', libraryIds: [1, 2] };
const row = (library, media = 'movie') => ({ tmdb_id: 1, library_id: library, media_type: media, overview: 'Example' });
/** All rows are on the first page. */
const onePage = read => ({ query: jest.fn(async (sql, parameters) => sql === INVENTORY_DESCRIPTION_PAGE_END_SQL
  ? { rows: [{ last: 12, items: 2 }] } : read(sql, parameters)) });

test.each(['movie', 'tv'])('binds %s to SQL and retains memberships outside the shortlist', async mediaType => {
  const rows = [row(99, mediaType), row(1, mediaType)];
  const client = onePage(async () => ({ rows }));
  const result = await readLiveInventoryDescriptionCorpus(client, { ...request, mediaType, key: `${mediaType}:90` });
  expect(client.query.mock.calls).toEqual([
    [INVENTORY_DESCRIPTION_PAGE_END_SQL, [[mediaType], 0, 5000]],
    [LIVE_INVENTORY_DESCRIPTION_CORPUS_SQL, [SOURCE_CONFLICT_AUTHORITY_RETENTION_DAYS, mediaType, 0, 12]],
  ]);
  expect(result.rows.map(item => item.library_id)).toEqual([1, 99]);
  expect(result.corpus.documents[0].libraryIds).toEqual([1, 99]);
});

test('scoped SQL filters before ordering/limits and leaves all-media consumers unchanged', () => {
  expect(LIVE_INVENTORY_DESCRIPTION_CORPUS_SQL).toContain('AND msi.media_type = $2::text');
  expect(LIVE_INVENTORY_DESCRIPTION_CORPUS_SQL.indexOf('msi.media_type = $2::text'))
    .toBeLessThan(LIVE_INVENTORY_DESCRIPTION_CORPUS_SQL.lastIndexOf('ORDER BY'));
  expect(LIVE_INVENTORY_DESCRIPTION_CORPUS_SQL).toContain('LIMIT 120001');
  expect(LIVE_INVENTORY_DESCRIPTION_CORPUS_SQL).toContain('NOT EXISTS');
  expect(LIVE_INVENTORY_DESCRIPTION_CORPUS_SQL).toContain('source_conflict.last_seen_at');
  expect(LIVE_INVENTORY_DESCRIPTION_CORPUS_SQL).toContain('l.is_active = true AND l.media_type = msi.media_type');
  expect(LIVE_INVENTORY_DESCRIPTION_CORPUS_SQL.replace('AND msi.media_type = $2::text ', '')
    .replace('AND msi.id > $3::integer AND msi.id <= $4::integer ', '').replace('LIMIT 120001', 'LIMIT 50001'))
    .toBe(buildInventoryDescriptionCorpusSql({ includeCandidateMetadata: true, includeCompanyMetadata: true, includeSourceItems: true }));
  expect(INVENTORY_DESCRIPTION_CORPUS_SQL).toBe(buildInventoryDescriptionCorpusSql());
  expect(INVENTORY_DESCRIPTION_CORPUS_SQL).not.toContain('$2');
  expect(buildInventoryDescriptionCorpusSql({ includeCandidateMetadata: true, includeEvaluationMetadata: true })).not.toContain('$2');
});

test('history projects only the latest overview inside the lazy fallback', () => {
  // Only the bounded approved-season array expands laterally; history stays lazy.
  expect(LIVE_INVENTORY_DESCRIPTION_CORPUS_SQL).toContain('LEFT JOIN LATERAL jsonb_array_elements(scoped_mapping.documents)');
  expect(LIVE_INVENTORY_DESCRIPTION_CORPUS_SQL).not.toMatch(/JOIN LATERAL\s*\(\s*SELECT/);
  expect(LIVE_INVENTORY_DESCRIPTION_CORPUS_SQL).not.toContain('SELECT h.metadata');
  expect(LIVE_INVENTORY_DESCRIPTION_CORPUS_SQL).toContain("(SELECT CASE WHEN jsonb_typeof(h.metadata->'overview')='string' THEN h.metadata->>'overview' END");
  expect(LIVE_INVENTORY_DESCRIPTION_CORPUS_SQL).toContain('ORDER BY h.created_at DESC, h.id DESC LIMIT 1)');
});

test.each([undefined, null, {}, { mediaType: null }, { mediaType: 'MOVIE' }, { mediaType: ['movie'] },
  { mediaType: "movie' OR true --" }, { key: 'tv:90' }, { key: 'movie:0' }, { key: 'movie:01' },
  { key: 'movie:-1' }, { key: 'movie:2147483648' }, { key: 'movie:90:extra' }, { key: 'movie:NaN' },
  { key: 'movie:' + '9'.repeat(20) }, { key: 90 }, { key: null }])('rejects missing, malformed or inconsistent scope before SELECT: %j', invalid => {
  const client = { query: jest.fn() };
  const input = invalid == null ? invalid : { ...request, ...invalid };
  if (invalid && Object.keys(invalid).length === 0) delete input.mediaType;
  return expect(readLiveInventoryDescriptionCorpus(client, input)).rejects.toThrow().then(() => {
    expect(client.query).not.toHaveBeenCalled();
  });
});

test('rejects rows of another media type, and answers that are not rows', async () => {
  await expect(readLiveInventoryDescriptionCorpus(onePage(async () => ({ rows: [row(1), row(2, 'tv')] })), request)).rejects.toThrow('scope_changed');
  for (const rows of [undefined, null, [null]]) {
    await expect(readLiveInventoryDescriptionCorpus(onePage(async () => ({ rows })), request)).rejects.toThrow();
  }
});

test.each(['key', 'mediaType'])('rejects scope mutation during the database read: %s', field => {
  const input = { ...request };
  return expect(readLiveInventoryDescriptionCorpus(onePage(async () => {
    input[field] = field === 'key' ? 'movie:91' : 'tv'; return { rows: [row(1)] };
  }), input)).rejects.toThrow('scope_changed');
});

test('cancellation before or after the read and database failures never yield corpus evidence', async () => {
  const controller = new AbortController(); controller.abort();
  const client = { query: jest.fn() };
  await expect(readLiveInventoryDescriptionCorpus(client, request, controller.signal)).rejects.toThrow();
  expect(client.query).not.toHaveBeenCalled();
  const later = new AbortController();
  await expect(readLiveInventoryDescriptionCorpus(onePage(async () => {
    later.abort(); return { rows: [row(1)] };
  }), request, later.signal)).rejects.toThrow();
  await expect(readLiveInventoryDescriptionCorpus({ query: async () => { throw new Error('database unavailable'); } }, request))
    .rejects.toThrow('database unavailable');
});

test('same-media row and unique-description budgets remain enforced', async () => {
  await expect(readLiveInventoryDescriptionCorpus(onePage(async () => ({ rows: Array(120001).fill(row(1)) })), request))
    .rejects.toThrow('corpus_limit_exceeded');
  const rows = Array.from({ length: 100001 }, (_, index) => ({ ...row(1), tmdb_id: index + 1, overview: `Unique ${index}` }));
  await expect(readLiveInventoryDescriptionCorpus(onePage(async () => ({ rows })), request))
    .rejects.toThrow('document_limit_exceeded');
  rows.pop();
  expect((await readLiveInventoryDescriptionCorpus(onePage(async () => ({ rows })), request)).corpus.texts.size).toBe(100000);
});
