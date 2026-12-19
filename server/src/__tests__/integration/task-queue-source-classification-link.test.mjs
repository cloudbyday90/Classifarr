/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { readFile } from 'node:fs/promises';
import { getPool } from './setup.mjs';

const migration = await readFile(new URL(
  '../../../../database/migrations/20261219_120000_task_queue_source_classification_link.sql', import.meta.url), 'utf8');
const query = (sql, params) => getPool().query(sql, params);
let ids;

beforeEach(() => { ids = []; });
afterEach(async () => { await query('DELETE FROM task_queue WHERE id = ANY($1::bigint[])', [ids]); });

async function insert(payload, { taskType = 'classification', link = null } = {}) {
  const { rows: [row] } = await query(`INSERT INTO task_queue (task_type, payload, status, source_classification_id)
    VALUES ($1, $2::jsonb, 'failed', $3) RETURNING id`, [taskType, JSON.stringify(payload), link]);
  ids.push(row.id);
  return row.id;
}
const link = async id => (await query('SELECT source_classification_id FROM task_queue WHERE id = $1', [id]))
  .rows[0].source_classification_id;

test('re-running the migration backfills only canonical positive bigint text from classification payloads', async () => {
  const canonical = await insert({ source: 'stale_cleanup', source_classification_id: '123' });
  const largest = await insert({ source_classification_id: '9223372036854775807' });
  const rejected = [];
  for (const value of [123, '0', '-1', '01', 'abc', '12.5', ' 12', '9223372036854775808', '99999999999999999999', null, true]) {
    rejected.push(await insert({ source_classification_id: value }));
  }
  rejected.push(await insert({ title: 'no link' }));
  const enrichment = await insert({ source_classification_id: '77' }, { taskType: 'metadata_enrichment' });
  const kept = await insert({ source_classification_id: '55' }, { link: 66 });

  await query(migration);

  expect(await link(canonical)).toBe(123);
  expect(await link(largest)).toBe('9223372036854775807');
  for (const id of rejected) expect(await link(id)).toBeNull();
  expect(await link(enrichment)).toBeNull();
  expect(await link(kept)).toBe(66);

  const again = await query('SELECT id, source_classification_id FROM task_queue WHERE id = ANY($1::bigint[]) ORDER BY id', [ids]);
  await query(migration);
  expect((await query('SELECT id, source_classification_id FROM task_queue WHERE id = ANY($1::bigint[]) ORDER BY id', [ids])).rows)
    .toEqual(again.rows);
});

test('the link is a positive, nullable bigint without a History foreign key', async () => {
  await expect(insert({}, { link: 0 })).rejects.toMatchObject({ code: '23514' });
  await expect(insert({}, { link: -4 })).rejects.toMatchObject({ code: '23514' });
  const orphan = await insert({}, { link: '9223372036854775807' });
  expect(await link(orphan)).toBe('9223372036854775807');
  const { rows: [column] } = await query(`SELECT data_type, is_nullable FROM information_schema.columns
    WHERE table_name = 'task_queue' AND column_name = 'source_classification_id'`);
  expect(column).toEqual({ data_type: 'bigint', is_nullable: 'YES' });
  const { rows: foreignKeys } = await query(`SELECT 1 FROM pg_constraint
    WHERE conrelid = 'task_queue'::regclass AND contype = 'f'
      AND (SELECT attnum FROM pg_attribute WHERE attrelid = 'task_queue'::regclass
        AND attname = 'source_classification_id') = ANY(conkey)`);
  expect(foreignKeys).toEqual([]);
});

test('a partial index covers linked tasks only', async () => {
  const { rows } = await query(`SELECT indexdef FROM pg_indexes
    WHERE tablename = 'task_queue' AND indexname = 'idx_task_queue_source_classification'`);
  expect(rows).toHaveLength(1);
  expect(rows[0].indexdef).toMatch(/\(source_classification_id\) WHERE \(source_classification_id IS NOT NULL\)/);
});
