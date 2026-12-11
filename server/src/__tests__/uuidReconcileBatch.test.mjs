/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';
import { createReconcileRegistry } from '../services/uuidReconcile/registry.mjs';
import {
  RECONCILE_BATCH_SIZE, RECONCILE_MAX_ATTEMPTS, readPosition, recordReconcileFailure, runReconcileBatch, SWEEP_ORDINAL_BASE,
} from '../services/uuidReconcile/batch.mjs';

const [OWN, REFERENCE] = createReconcileRegistry([
  { referenceId: 'parents.id', domain: 'fixture', mode: 'fill_own_uid', table: 'parents', keyColumns: ['id'], uidColumn: 'uid',
    createdAt: { column: 'created_at', type: 'timestamp' } },
  { referenceId: 'children.parent_id', domain: 'fixture', mode: 'fill_reference', table: 'children', keyColumns: ['id', 'part'],
    uidColumn: 'parent_id_uid', sourceColumn: 'parent_id', target: { table: 'parents', legacyColumn: 'id', uidColumn: 'uid' },
    survivesTargetDeletion: false },
]);

/** Answers by statement shape; records every statement and its parameters. */
function fakeQuery({ work = { work_kind: 'key_backfill', work_key: 'parents.id', status: 'pending', resume_after: null },
  admission = true, gate = 'ready', present = true, walk = { walked: 2, filled: 2, unresolved: 0, last: { ms: 'x', key: ['2'], ordinal: 1 } },
  count = 7, verify = { pending: 0, unresolved: 0 }, failOn = null } = {}) {
  const calls = [];
  const query = jest.fn(async (text, params) => {
    calls.push({ text, params });
    if (failOn && text.includes(failOn)) throw Object.assign(new Error('synthetic'), { code: '57014' });
    if (text.includes('pg_try_advisory_xact_lock_shared')) return { rows: [{ acquired: admission }] };
    if (text.includes('restore_gates')) return { rows: gate ? [{ gate_state: gate }] : [] };
    if (text.includes('to_regclass')) return { rows: [{ present }] };
    if (text.includes('FOR UPDATE') && text.startsWith('SELECT work_kind')) return { rows: work ? [work] : [] };
    if (text.startsWith('WITH work AS')) return { rows: [walk] };
    if (text.includes('AS total')) return { rows: [{ total: String(count) }] };
    if (text.includes('AS pending')) return { rows: [{ pending: String(verify.pending), unresolved: String(verify.unresolved) }] };
    return { rows: [], rowCount: 1 };
  });
  return { query, calls, texts: () => calls.map(call => call.text) };
}

const updateOf = fake => fake.calls.find(call => call.text.startsWith('UPDATE public.schema_upgrade_work'));

describe('position', () => {
  test.each([
    [null, { phase: 'fill', sweep: 0, after: null }],
    [{ phase: 'verify', sweep: 2, after: { key: ['1'] } }, { phase: 'verify', sweep: 2, after: null }],
    [{ phase: 'fill', sweep: 1, after: { ms: 'm', key: ['5'], ordinal: 3 } }, { phase: 'fill', sweep: 1, after: { ms: 'm', key: ['5'], ordinal: 3 } }],
    [{ phase: 'other', sweep: -1, after: { key: 'x' } }, { phase: 'fill', sweep: 0, after: null }],
  ])('reads %j', (value, expected) => {
    expect(readPosition(value)).toEqual(expected);
  });
});

describe('one batch', () => {
  test('bounds every transaction, and refuses a batch over 500 rows or an unknown fence', async () => {
    const fake = fakeQuery();
    await runReconcileBatch({ query: fake.query, enrolment: OWN, fence: 'exclusive' });
    expect(fake.texts().slice(0, 5)).toEqual(['BEGIN', "SET LOCAL statement_timeout = '5s'", "SET LOCAL lock_timeout = '1s'",
      "SET LOCAL transaction_timeout = '10s'", 'SET LOCAL search_path = pg_catalog, public, pg_temp']);
    expect(fake.texts().at(-1)).toBe('COMMIT');
    expect(RECONCILE_BATCH_SIZE).toBe(500);
    await expect(runReconcileBatch({ query: fake.query, enrolment: OWN, fence: 'exclusive', batchSize: 501 })).rejects.toThrow('uuid_reconcile_batch_size_invalid');
    await expect(runReconcileBatch({ query: fake.query, enrolment: OWN, fence: 'none' })).rejects.toThrow('uuid_reconcile_fence_invalid');
  });

  test.each([
    ['the runtime lock is held', { admission: false }, { outcome: 'deferred', reason: 'runtime_or_restore_active' }],
    ['the restore gate is not ready', { gate: 'restore_in_progress' }, { outcome: 'deferred', reason: 'restore_verification_required' }],
    ['the restore gate row is missing', { gate: null }, { outcome: 'deferred', reason: 'restore_verification_required' }],
  ])('the shared fence defers when %s, and writes nothing', async (_label, options, expected) => {
    const fake = fakeQuery(options);
    expect(await runReconcileBatch({ query: fake.query, enrolment: OWN, fence: 'shared' })).toEqual(expected);
    expect(fake.texts().at(-1)).toBe('ROLLBACK');
    expect(fake.texts().some(text => text.startsWith('UPDATE') || text.startsWith('INSERT') || text.startsWith('WITH'))).toBe(false);
  });

  test('the exclusive fence takes no shared lock and reads no restore gate', async () => {
    const fake = fakeQuery();
    await runReconcileBatch({ query: fake.query, enrolment: OWN, fence: 'exclusive' });
    expect(fake.texts().some(text => text.includes('pg_try_advisory_xact_lock_shared') || text.includes('restore_gates'))).toBe(false);
  });

  test.each([
    ['no work table', { present: false }, { outcome: 'unavailable', reason: 'work_table_missing' }],
    ['no saved key backfill row', { work: null }, { outcome: 'missing', reason: 'backfill_ceiling_missing' }],
    ['a paused row', { work: { work_kind: 'key_backfill', work_key: 'parents.id', status: 'paused', resume_after: null } }, { outcome: 'paused' }],
    ['a failed row', { work: { work_kind: 'key_backfill', work_key: 'parents.id', status: 'failed', resume_after: null } }, { outcome: 'skipped', status: 'failed' }],
    ['a complete row without a re-check', { work: { work_kind: 'key_backfill', work_key: 'parents.id', status: 'complete', resume_after: null } }, { outcome: 'skipped', status: 'complete' }],
  ])('%s rolls back without walking', async (_label, options, expected) => {
    const fake = fakeQuery(options);
    expect(await runReconcileBatch({ query: fake.query, enrolment: OWN, fence: 'exclusive' })).toEqual(expected);
    expect(fake.texts().at(-1)).toBe('ROLLBACK');
    expect(fake.texts().some(text => text.startsWith('WITH work AS'))).toBe(false);
  });

  test('a key backfill never creates its own row; a reference creates its row on first use', async () => {
    const ownFake = fakeQuery();
    await runReconcileBatch({ query: ownFake.query, enrolment: OWN, fence: 'exclusive' });
    expect(ownFake.texts().some(text => text.startsWith('INSERT'))).toBe(false);
    const referenceFake = fakeQuery({ work: { work_kind: 'reference_reconcile', work_key: 'children.parent_id', status: 'pending', resume_after: null } });
    await runReconcileBatch({ query: referenceFake.query, enrolment: REFERENCE, fence: 'exclusive' });
    const insert = referenceFake.calls.find(call => call.text.startsWith('INSERT'));
    expect(insert.text).toContain('ON CONFLICT (work_kind, work_key) DO NOTHING');
    expect(insert.params).toEqual(['children.parent_id', 'fixture']);
  });

  test('the first batch of a sweep counts its rows and saves the walk position; a full page continues', async () => {
    const fake = fakeQuery({ walk: { walked: 2, filled: 2, unresolved: 0, last: { ms: '2026-01-01T00:00:00.001', key: ['9'], ordinal: 4 } } });
    expect(await runReconcileBatch({ query: fake.query, enrolment: OWN, fence: 'exclusive', batchSize: 2 }))
      .toEqual({ outcome: 'filled', walked: 2, filled: 2, unresolved: 0 });
    const walk = fake.calls.find(call => call.text.startsWith('WITH work AS'));
    // Ceiling and position come from the locked work row in SQL; the ordinal base is 0 in the first sweep.
    expect(walk.params).toEqual(['parents.id', 2, 0]);
    expect(walk.text).toContain('FOR UPDATE OF t');
    expect(walk.text).not.toContain('SKIP LOCKED');
    expect(walk.text).toContain(`(t."created_at" AT TIME ZONE 'UTC')`);
    expect(walk.text).toContain('AND t."uid" IS NULL');
    const update = updateOf(fake);
    expect(update.params).toEqual(['key_backfill', 'parents.id', true, 7, 2, 0,
      JSON.stringify({ phase: 'fill', sweep: 0, after: { ms: '2026-01-01T00:00:00.001', key: ['9'], ordinal: 4 } }), 2]);
  });

  test('a short page ends the walk and verification is next; a later sweep uses the high ordinal base', async () => {
    const fake = fakeQuery({ work: { work_kind: 'key_backfill', work_key: 'parents.id', status: 'running',
      resume_after: { phase: 'fill', sweep: 1, after: { ms: 'm', key: ['3'], ordinal: 0 } } }, walk: { walked: 1, filled: 0, unresolved: 0, last: null } });
    expect(await runReconcileBatch({ query: fake.query, enrolment: OWN, fence: 'exclusive', batchSize: 2 }))
      .toEqual({ outcome: 'fill_done', walked: 1, filled: 0, unresolved: 0 });
    expect(fake.calls.find(call => call.text.startsWith('WITH work AS')).params[2]).toBe(SWEEP_ORDINAL_BASE);
    expect(fake.texts().some(text => text.includes('AS total'))).toBe(false);
    expect(updateOf(fake).params.slice(2)).toEqual([false, null, 1, 0, JSON.stringify({ phase: 'verify', sweep: 1, after: null }), 0]);
  });

  test('a reference walk re-checks the legacy value and leaves rows with a missing target alone', async () => {
    const fake = fakeQuery({ work: { work_kind: 'reference_reconcile', work_key: 'children.parent_id', status: 'pending', resume_after: null } });
    await runReconcileBatch({ query: fake.query, enrolment: REFERENCE, fence: 'exclusive' });
    const walk = fake.calls.find(call => call.text.startsWith('WITH work AS'));
    expect(walk.text).toContain('c."parent_id" IS NOT DISTINCT FROM b.source');
    expect(walk.text).toContain('(b.source IS NULL OR b.found IS NOT NULL)');
    expect(walk.text).toContain('(c."id", c."part") > ((work.after_key ->> 0)::bigint, (work.after_key ->> 1)::bigint)');
    expect(walk.params).toEqual(['children.parent_id', RECONCILE_BATCH_SIZE]);
  });

  test.each([
    [{ pending: 3, unresolved: 0 }, OWN, 'reopened', null],
    [{ pending: 0, unresolved: 0 }, OWN, 'complete', ['complete', null, 0]],
    [{ pending: 0, unresolved: 2 }, REFERENCE, 'failed', ['failed', 'unresolved_references', 2]],
  ])('verification %j decides %s', async (verify, enrolment, outcome, params) => {
    const fake = fakeQuery({ verify, work: { work_kind: enrolment.workKind, work_key: enrolment.referenceId, status: 'running',
      resume_after: { phase: 'verify', sweep: 0 } } });
    expect((await runReconcileBatch({ query: fake.query, enrolment, fence: 'exclusive' })).outcome).toBe(outcome);
    const update = updateOf(fake);
    if (params) expect(update.params.slice(2, 5)).toEqual(params);
    else expect(update.params[2]).toBe(JSON.stringify({ phase: 'fill', sweep: 1, after: null }));
  });

  test('a surviving reference with a missing target completes with the count saved', async () => {
    const [, survives] = createReconcileRegistry([
      { referenceId: 'parents.id', domain: 'fixture', mode: 'fill_own_uid', table: 'parents', keyColumns: ['id'], uidColumn: 'uid', createdAt: null },
      { ...REFERENCE, target: { ...REFERENCE.target }, keyColumns: [...REFERENCE.keyColumns], survivesTargetDeletion: true },
    ]);
    const fake = fakeQuery({ verify: { pending: 0, unresolved: 2 }, work: { work_kind: 'reference_reconcile', work_key: 'children.parent_id',
      status: 'running', resume_after: { phase: 'verify', sweep: 0 } } });
    expect(await runReconcileBatch({ query: fake.query, enrolment: survives, fence: 'exclusive' })).toEqual({ outcome: 'complete', unresolved: 2 });
  });

  test('a re-check of a complete row verifies it again and reopens it when rows appeared', async () => {
    const fake = fakeQuery({ verify: { pending: 1, unresolved: 0 }, work: { work_kind: 'key_backfill', work_key: 'parents.id', status: 'complete',
      resume_after: { phase: 'verify', sweep: 2 } } });
    expect(await runReconcileBatch({ query: fake.query, enrolment: OWN, fence: 'exclusive', reverify: true })).toEqual({ outcome: 'reopened', pending: 1 });
  });

  test('a statement error rolls the batch back and is rethrown', async () => {
    const fake = fakeQuery({ failOn: 'WITH work AS' });
    await expect(runReconcileBatch({ query: fake.query, enrolment: OWN, fence: 'exclusive' })).rejects.toMatchObject({ code: '57014' });
    expect(fake.texts().at(-1)).toBe('ROLLBACK');
    expect(fake.texts()).not.toContain('COMMIT');
  });
});

describe('failure accounting', () => {
  test('counts an attempt in its own short transaction and stops the work at the fifth', async () => {
    const fake = fakeQuery();
    await recordReconcileFailure({ query: fake.query, enrolment: OWN, reasonId: 'database_busy' });
    expect(fake.texts()[0]).toBe('BEGIN');
    expect(fake.texts().at(-1)).toBe('COMMIT');
    const update = updateOf(fake);
    expect(update.params).toEqual(['key_backfill', 'parents.id', 'database_busy', RECONCILE_MAX_ATTEMPTS]);
    expect(update.text).toContain("status IN ('pending', 'running')");
    expect(RECONCILE_MAX_ATTEMPTS).toBe(5);
  });

  test('rolls back and rethrows when it cannot save', async () => {
    const fake = fakeQuery({ failOn: 'UPDATE public.schema_upgrade_work' });
    await expect(recordReconcileFailure({ query: fake.query, enrolment: OWN, reasonId: 'batch_failed' })).rejects.toThrow('synthetic');
    expect(fake.texts().at(-1)).toBe('ROLLBACK');
  });
});
