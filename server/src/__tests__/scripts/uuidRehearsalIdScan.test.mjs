/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';
import { loadReferenceManifest } from '../../scripts/referenceManifest/manifestSchema.mjs';
import { BLOCKING_PHASES, assessIdScan, scanJsonIdFields } from '../../scripts/uuidRehearsal/idScan.mjs';
import { createReceipt, toReceiptJson, validateReceipt } from '../../scripts/uuidRehearsal/receipt.mjs';

const column = (table, phase, extra = {}) => ({ table, column: 'payload', type: 'jsonb', phase, ids: 'paths',
  paths: [{ path: '$.task_id', target: 'task_queue.id' }], nonReferenceKeys: ['$.tmdb_id'], ...extra });

/** `values` maps a table to its stored JSON values; a table that is not listed does not exist. */
function fakePool(values, { failOn = null } = {}) {
  let rows = [];
  const statements = [];
  const client = {
    release: jest.fn(),
    query: jest.fn(async (text, params) => {
      statements.push(text);
      if (failOn && text.includes(failOn)) throw new Error('connection lost');
      if (text.includes('a.attname = $2')) return { rows: Object.hasOwn(values, params[0]) ? [{ present: 1 }] : [] };
      if (text.includes('DECLARE')) {
        rows = values[text.match(/FROM public\."([a-z_]+)"/)[1]].map(value => ({ value }));
        return { rows: [] };
      }
      if (text.startsWith('FETCH')) return { rows: rows.splice(0, Number(text.match(/FORWARD (\d+)/)[1])) };
      return { rows: [] };
    }),
  };
  return { pool: { connect: async () => client }, client, statements };
}

describe('the scan for ID-like JSON fields the manifest does not list', () => {
  test('reads every row in batches, read-only, and finds a field only the last row holds', async () => {
    const values = [...Array.from({ length: 5 }, () => ({ task_id: '1', tmdb_id: 2 })), { note: { owner_id: 9 } }];
    const { pool, client, statements } = fakePool({ task_queue: values });
    const scan = await scanJsonIdFields(pool, { jsonColumns: [column('task_queue', 3)] }, { fetchRows: 2 });
    expect(scan).toMatchObject({ columns: 1, rows: 6, absent: [], opaque: [], incomplete: [] });
    expect(scan.undeclared).toEqual([{ column: 'task_queue.payload', phase: 3, fields: ['$.note.owner_id'] }]);
    expect(statements[1]).toBe('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    expect(statements.some(text => /LIMIT|INSERT|UPDATE|DELETE/.test(text))).toBe(false);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  test('names fields only: stored values and free-text member names never reach the result', async () => {
    const { pool } = fakePool({ libraries: [{ 'My Private Library': { library_id: 41 }, secret_id: 'sk-private' }] });
    const scan = await scanJsonIdFields(pool, { jsonColumns: [column('libraries', 7)] });
    expect(scan.undeclared[0].fields).toEqual(['$.*.library_id', '$.secret_id']);
    expect(JSON.stringify(scan)).not.toMatch(/Private|sk-private|41/);
  });

  test('attribute names owned by the application stay readable; other dotted names, such as hosts, are masked', async () => {
    const { pool } = fakePool({ libraries: [{ attributes: { 'classifarr.policy.read.policy_id': 4, 'plex.home.example_id': 5 } }] });
    const scan = await scanJsonIdFields(pool, { jsonColumns: [column('libraries', 7)] });
    expect(scan.undeclared[0].fields).toEqual(['$.attributes.*', '$.attributes["classifarr.policy.read.policy_id"]']);
    expect(JSON.stringify(scan)).not.toMatch(/plex/);
  });

  test('a declared list covers the member that holds it, and only that member', async () => {
    const paths = [{ path: '$.context.library_ids[*]', target: 'libraries.id' }];
    const { pool } = fakePool({ task_queue: [{ context: { library_ids: [1, 2], policy_ids: [3] } }] });
    const scan = await scanJsonIdFields(pool, { jsonColumns: [column('task_queue', 3, { paths })] });
    expect(scan.undeclared).toEqual([{ column: 'task_queue.payload', phase: 3, fields: ['$.context.policy_ids'] }]);
  });

  test('objects keyed by a number are listed for review without the number, unless a declared path covers them', async () => {
    const { pool } = fakePool({ task_queue: [{ scores: { 12: 0.5, 13: 0.7 }, params: { 4: 'x' } }] });
    const scan = await scanJsonIdFields(pool, { jsonColumns: [column('task_queue', 3, { nonReferenceKeys: ['$.params.*'] })] });
    expect(scan.numberedMembers).toEqual([{ column: 'task_queue.payload', phase: 3, fields: ['$.scores.*'] }]);
    expect(scan.undeclared).toEqual([]);
  });

  test('a mirrored column uses its source paths; opaque and missing columns are listed, not read', async () => {
    const source = column('classification_history', 4);
    const mirror = column('policy_feedback_log', 7, { paths: undefined, nonReferenceKeys: undefined, mirrorOf: 'classification_history.payload' });
    const { pool } = fakePool({ classification_history: [], policy_feedback_log: [{ task_id: 5 }], blobs: [{ any_id: 1 }] });
    const scan = await scanJsonIdFields(pool, { jsonColumns: [source, mirror, column('blobs', 7, { ids: 'opaque' }), column('gone', 3)] });
    expect(scan).toMatchObject({ columns: 2, undeclared: [], opaque: ['blobs.payload'], absent: ['gone.payload'] });
  });

  test('a value too deep to read fully is reported instead of passing silently', async () => {
    let deep = { hidden_id: 1 };
    for (let level = 0; level < 80; level += 1) deep = { a: deep };
    const { pool } = fakePool({ task_queue: [deep] });
    const scan = await scanJsonIdFields(pool, { jsonColumns: [column('task_queue', 3)] });
    expect(scan.incomplete).toEqual([{ column: 'task_queue.payload', phase: 3 }]);
    expect(assessIdScan(scan).status).toBe('failed');
  });

  test('a failed read rolls back, releases the connection and fails the scan', async () => {
    const { pool, client, statements } = fakePool({ task_queue: [{}] }, { failOn: 'FETCH' });
    await expect(scanJsonIdFields(pool, { jsonColumns: [column('task_queue', 3)] })).rejects.toThrow('connection lost');
    expect(statements.at(-1)).toBe('ROLLBACK');
    expect(client.release).toHaveBeenCalledTimes(1);
    await expect(scanJsonIdFields(pool, { jsonColumns: [column('bad"name', 3)] })).rejects.toThrow('id_scan_identifier_invalid');
  });
});

describe('the scan result', () => {
  const scan = undeclared => ({ columns: 3, rows: 10, absent: [], opaque: [], incomplete: [], numberedMembers: [], undeclared });

  test('an undeclared field fails the pilot, queue and History phases and is only reported for later ones', () => {
    expect(BLOCKING_PHASES).toEqual([1, 3, 4]);
    for (const phase of BLOCKING_PHASES) {
      const result = assessIdScan(scan([{ column: 'a.b', phase, fields: ['$.x_id'] }]));
      expect(result.status).toBe('failed');
      expect(result.detail).toContain('a.b: $.x_id');
    }
    const later = assessIdScan(scan([{ column: 'a.b', phase: 5, fields: ['$.x_id'] }]));
    expect(later.status).toBe('passed');
    expect(later.detail).toContain('1 column(s) of later phases');
    expect(assessIdScan(scan([])).status).toBe('passed');
  });

  test('the blocking phases are exactly the ones the checked-in manifest has fully reviewed', () => {
    const { jsonColumns } = loadReferenceManifest();
    expect(jsonColumns.filter(entry => BLOCKING_PHASES.includes(entry.phase) && entry.ids === 'unreviewed')).toEqual([]);
  });

  test('the receipt keeps the scan', () => {
    const receipt = createReceipt({ runId: '20261223T101500Z-1a2b3c4d', startedAt: '2026-12-23T10:15:00.000Z',
      source: { kind: 'synthetic' }, copies: 2, seed: 7 });
    receipt.identifiers.pinnedRelease = { tag: 'v0.48.4-beta', commit: 'a'.repeat(40) };
    expect(validateReceipt(toReceiptJson(receipt)).idScan).toBeNull();
    receipt.idScan = scan([{ column: 'a.b', phase: 5, fields: ['$.x_id'] }]);
    expect(validateReceipt(toReceiptJson(receipt)).idScan.undeclared).toHaveLength(1);
  });
});
