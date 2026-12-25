/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { getPool } from './setup.mjs';
import { executeSemanticVectorSearch } from '../../services/ragRetrieverQuery.mjs';
import { resolvePgvectorRecallTuning } from '../../services/pgvectorRecallTuning.mjs';
import { resolveRetrievalIdentity } from '../../services/ragRetrieverIdentity.mjs';

const NEAR = 0.002, FAR = 0.02;
let libraryId, dimensions, queryVector;

/** Vectors spread around the query: a larger noise is a larger distance. */
async function insertTitles({ count, mediaType, noise, prefix, tmdbStart = null }) {
  await getPool().query(`WITH titles AS (
      INSERT INTO classification_history(media_type, title, year, tmdb_id, library_id, status, method)
      SELECT $2, $4 || ' ' || n, 2031, $5::integer + n, $6, 'completed', 'existing_media' FROM generate_series(1, $1::integer) n
      RETURNING id)
    INSERT INTO classification_embeddings(classification_id, embedding_dims, provider, model, embedding)
    SELECT id, ${dimensions}, 'synthetic', 'synthetic-text',
      (SELECT ('[' || string_agg(CASE WHEN d = 1 THEN '1' ELSE (random() * $3::float8 + id * 0)::text END, ',' ORDER BY d) || ']')::vector
       FROM generate_series(1, ${dimensions}) d)
    FROM titles`, [count, mediaType, noise, prefix, tmdbStart, libraryId]);
}

async function search(metadata, tuning = {}) {
  const client = await getPool().connect();
  const rowCounts = [];
  try {
    await client.query('BEGIN');
    // The fixture is small, so the first search needs a push towards the index a large installation uses.
    await client.query('SET LOCAL enable_seqscan = off; SET LOCAL enable_sort = off');
    const plans = [];
    const observed = { query: async (text, values) => {
      if (text.includes("'enable_indexscan'")) await client.query('SET LOCAL enable_seqscan = on; SET LOCAL enable_sort = on');
      if (text.includes('WITH candidates AS')) {
        plans.push((await client.query(`EXPLAIN ${text}`, values)).rows.map(row => row['QUERY PLAN']).join('\n'));
      }
      const result = await client.query(text, values);
      if (text.includes('WITH candidates AS')) rowCounts.push(result.rows.length);
      return result;
    } };
    const { rows } = await executeSemanticVectorSearch({ withTransaction: work => work(observed) }, {
      vectorString: queryVector, imageVectorString: null, textWeight: 1, imageWeight: 0, candidateLimit: 50, limit: 5,
      recallTuning: { ...resolvePgvectorRecallTuning({ efSearch: 40 }), ...tuning },
      identity: resolveRetrievalIdentity(metadata),
    });
    return { rows, rowCounts, usesIndex: plans.map(plan => plan.includes('idx_embeddings_hnsw')) };
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

beforeAll(async () => {
  const pool = getPool();
  const { rows: [column] } = await pool.query("SELECT atttypmod AS size FROM pg_attribute WHERE attrelid = 'classification_embeddings'::regclass AND attname = 'embedding'");
  dimensions = column.size;
  queryVector = JSON.stringify(Array.from({ length: dimensions }, (_, index) => (index === 0 ? 1 : 0)));
  const { rows: [server] } = await pool.query("INSERT INTO media_server(type,name,url,api_key) VALUES ('jellyfin','Synthetic','http://synthetic.invalid','synthetic-only') RETURNING id");
  ({ rows: [{ id: libraryId }] } = await pool.query("INSERT INTO libraries(media_server_id,external_id,name,media_type) VALUES ($1,'synthetic','Synthetic','movie') RETURNING id", [server.id]));
  await insertTitles({ count: 600, mediaType: 'tv', noise: NEAR, prefix: 'Close Series', tmdbStart: 1000 });
  await insertTitles({ count: 8, mediaType: 'movie', noise: FAR, prefix: 'Distant Film', tmdbStart: 1000 });
  await pool.query('ANALYZE classification_embeddings; ANALYZE classification_history');
});

test('an index that stops at the nearest wrong media type is repeated exactly instead of returning nothing', async () => {
  const { rows, rowCounts, usesIndex } = await search({ title: 'New Film', media_type: 'movie', tmdb_id: 5 }, { iterativeScan: 'off' });
  expect(usesIndex).toEqual([true, false]);
  expect(rowCounts[0]).toBeLessThan(5);
  expect(rowCounts).toHaveLength(2);
  expect(rows).toHaveLength(5);
  expect(rows.every(row => row.media_type === 'movie')).toBe(true);
});

test('the default iterative scan passes the wrong media type without a second search', async () => {
  const { rows, rowCounts, usesIndex } = await search({ title: 'New Film', media_type: 'movie', tmdb_id: 5 });
  expect(usesIndex).toEqual([true]);
  expect(rowCounts).toEqual([5]);
  expect(rows.every(row => row.media_type === 'movie')).toBe(true);
});

test('fewer matches than asked for are returned as they are', async () => {
  const pool = getPool();
  await pool.query(`UPDATE classification_embeddings SET is_stale = true WHERE classification_id IN (
    SELECT id FROM classification_history WHERE media_type = 'movie' AND tmdb_id > 1003)`);
  try {
    const { rows, rowCounts } = await search({ title: 'New Film', media_type: 'movie', tmdb_id: 5 });
    expect(rowCounts).toEqual([3, 3]);
    expect(rows).toHaveLength(3);
  } finally {
    await pool.query('UPDATE classification_embeddings SET is_stale = false');
  }
});

test('a title never finds itself, while the same number in the other media type stays', async () => {
  const all = { title: 'New Film', media_type: 'movie', tmdb_id: 5 };
  const nearest = (await search(all)).rows[0];
  const own = Number(nearest.title.split(' ').at(-1));
  const again = (await search({ title: 'Renamed Since', media_type: 'movie', tmdb_id: 1000 + own })).rows;
  expect(again).toHaveLength(5);
  expect(again.map(row => row.title)).not.toContain(nearest.title);

  const series = (await search({ title: 'Unrelated', media_type: 'tv', tmdb_id: 5 })).rows[0];
  const sameNumber = 1000 + Number(series.title.split(' ').at(-1));
  await getPool().query("UPDATE classification_history SET tmdb_id = $1 WHERE media_type = 'movie' AND title = $2", [sameNumber, nearest.title]);
  expect((await search(all)).rows[0].title).toBe(nearest.title);
});

test('without a TMDB number the title and year decide, and an unknown year matches any', async () => {
  const nearest = (await search({ title: 'New Film', media_type: 'movie' })).rows[0];
  const titles = async metadata => (await search({ media_type: 'movie', ...metadata })).rows.map(row => row.title);
  expect(await titles({ title: `  ${nearest.title.toUpperCase()} `, year: 2031 })).not.toContain(nearest.title);
  expect(await titles({ title: nearest.title })).not.toContain(nearest.title);
  expect(await titles({ title: nearest.title, year: 1999 })).toContain(nearest.title);

  await getPool().query('UPDATE classification_history SET tmdb_id = NULL WHERE title = $1', [nearest.title]);
  expect(await titles({ title: nearest.title, year: 2031, tmdb_id: 77 })).not.toContain(nearest.title);
  expect(await titles({ title: 'New Film', year: 2031, tmdb_id: 77 })).toContain(nearest.title);
});

test('an unknown media type keeps every row instead of emptying the search', async () => {
  expect((await search({ title: 'New Film' })).rows).toHaveLength(5);
  expect((await search({})).rows).toHaveLength(5);
});
