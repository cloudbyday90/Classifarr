/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createReconcileRegistry } from '../services/uuidReconcile/registry.mjs';
import {
  domainReconcileState, isDomainReconciled, parseUpgradeWorkAction, readUpgradeWork, reopenDomainReconcileWork,
  setUpgradeWorkPaused, summarizeReconcileStep, UPGRADE_WORK_REASONS,
} from '../services/uuidReconcile/status.mjs';
import { assessUpgradeHold } from '../services/upgradeHoldAssessment.mjs';
import { describeServerVersion } from '../services/databaseServerVersion.mjs';

const REGISTRY = createReconcileRegistry([
  { referenceId: 'parents.id', domain: 'fixture', mode: 'fill_own_uid', table: 'parents', keyColumns: ['id'], uidColumn: 'uid', createdAt: null },
  { referenceId: 'children.parent_id', domain: 'fixture', mode: 'fill_reference', table: 'children', keyColumns: ['id'],
    uidColumn: 'parent_id_uid', sourceColumn: 'parent_id', target: { table: 'parents', legacyColumn: 'id', uidColumn: 'uid' },
    survivesTargetDeletion: false },
]);
const AT = new Date('2026-12-11T12:00:00.000Z');
const saved = (overrides = {}) => ({ work_kind: 'key_backfill', work_key: 'parents.id', domain: 'fixture', status: 'running',
  rows_total: '10', rows_done: '4', rows_unresolved: '0', reason_id: null, attempts: 0, revision: '2', verified_at: null,
  started_at: AT, updated_at: AT, completed_at: null, ...overrides });
const database = (rows, present = true) => ({ query: jest.fn(async text => (text.includes('to_regclass')
  ? { rows: [{ present }] } : { rows })) });

describe('reading work', () => {
  test('maps saved rows to camelCase numbers and adds enrolments without a row', async () => {
    const work = await readUpgradeWork({ database: database([saved()]), registry: REGISTRY });
    expect(work).toEqual([
      { workKind: 'key_backfill', workKey: 'parents.id', domain: 'fixture', mode: 'fill_own_uid', status: 'running', rowsTotal: 10,
        rowsDone: 4, rowsUnresolved: 0, reasonId: null, attempts: 0, revision: 2, verifiedAt: null, startedAt: AT.toISOString(),
        updatedAt: AT.toISOString(), completedAt: null, enrolled: true, saved: true, actions: { pause: true, resume: false } },
      { workKind: 'reference_reconcile', workKey: 'children.parent_id', domain: 'fixture', mode: 'fill_reference', status: 'pending',
        rowsTotal: null, rowsDone: 0, rowsUnresolved: 0, reasonId: null, attempts: 0, revision: null, verifiedAt: null,
        startedAt: null, updatedAt: null, completedAt: null, enrolled: true, saved: false, actions: { pause: false, resume: false } },
    ]);
  });

  test('a key backfill without its expand row is failed; an unknown saved reason is shown as a failed batch', async () => {
    const [own] = await readUpgradeWork({ database: database([]), registry: REGISTRY });
    expect(own).toMatchObject({ status: 'failed', reasonId: 'backfill_ceiling_missing', saved: false, actions: { pause: false, resume: false } });
    const [row] = await readUpgradeWork({ database: database([saved({ status: 'failed', reason_id: 'private_text' })]), registry: REGISTRY });
    expect(row).toMatchObject({ reasonId: 'batch_failed', actions: { pause: false, resume: true } });
  });

  test('rows no enrolment names are listed without actions; a schema without the table has no rows', async () => {
    const [row] = await readUpgradeWork({ database: database([saved({ work_key: 'retired.id' })]), registry: createReconcileRegistry([]) });
    expect(row).toMatchObject({ enrolled: false, mode: null, actions: { pause: false, resume: false } });
    const missing = database([], false);
    expect(await readUpgradeWork({ database: missing, registry: createReconcileRegistry([]) })).toEqual([]);
    expect(missing.query).toHaveBeenCalledTimes(1);
  });

  test('reads at most 500 rows', async () => {
    const db = database([]);
    await readUpgradeWork({ database: db, registry: createReconcileRegistry([]) });
    expect(db.query.mock.calls[1][0]).toContain('LIMIT 500');
  });

  test('the fixed reason set matches the client copy', () => {
    const client = readFileSync(resolve(import.meta.dirname, '../../../client/src/utils/upgradeWorkPresentation.js'), 'utf8');
    const block = client.slice(client.indexOf('UPGRADE_WORK_REASON_COPY'), client.indexOf('})', client.indexOf('UPGRADE_WORK_REASON_COPY')));
    expect([...block.matchAll(/^\s+([a-z_]+):/gm)].map(match => match[1]).sort()).toEqual([...UPGRADE_WORK_REASONS].sort());
  });
});

describe('the reconcile step and domain state', () => {
  const row = (overrides = {}) => ({ workKind: 'key_backfill', workKey: 'parents.id', status: 'complete', rowsTotal: 10, rowsDone: 10,
    reasonId: null, attempts: 0, saved: true, verifiedAt: AT.toISOString(), updatedAt: AT.toISOString(), ...overrides });

  test.each([
    [[], 'pending'],
    [[row()], 'complete'],
    [[row(), row({ workKey: 'children.parent_id', workKind: 'reference_reconcile', status: 'running' })], 'running'],
    [[row({ status: 'paused' }), row({ status: 'running' })], 'paused'],
    [[row({ status: 'failed' }), row({ status: 'paused' })], 'failed'],
    [[row({ workKind: 'contract_gate', status: 'failed' })], 'pending'],
  ])('rows %j make the step %s', (work, status) => {
    expect(summarizeReconcileStep(work).status).toBe(status);
  });

  test('progress sums counted rows; the last problem names a saved reason, never a pause', () => {
    const step = summarizeReconcileStep([
      row({ rowsDone: 12, rowsTotal: 10 }),
      row({ workKey: 'b.id', status: 'running', rowsDone: 3, rowsTotal: 20, attempts: 2, reasonId: 'database_busy', updatedAt: '2026-12-11T12:00:05.000Z' }),
      row({ workKey: 'c.id', status: 'paused', rowsTotal: null, reasonId: 'paused_by_administrator', updatedAt: '2026-12-11T12:00:09.000Z' }),
    ]);
    expect(step).toEqual({ id: 'reconcile', status: 'paused', progress: { done: 13, total: 30 }, updatedAt: '2026-12-11T12:00:09.000Z',
      lastError: { reasonId: 'database_busy', at: '2026-12-11T12:00:05.000Z' } });
  });

  test('a domain is reconciled only when every enrolment is saved, complete and verified; one with no enrolments never is', () => {
    const complete = [row(), row({ workKind: 'reference_reconcile', workKey: 'children.parent_id' })];
    expect(isDomainReconciled(complete, REGISTRY, 'fixture')).toBe(true);
    expect(isDomainReconciled([complete[0]], REGISTRY, 'fixture')).toBe(false);
    expect(isDomainReconciled([complete[0], { ...complete[1], saved: false }], REGISTRY, 'fixture')).toBe(false);
    expect(isDomainReconciled(complete, REGISTRY, 'other')).toBe(false);
    expect(domainReconcileState(complete, REGISTRY, 'fixture')).toBe('reconciled');
    expect(domainReconcileState([row({ status: 'paused' })], REGISTRY, 'fixture')).toBe('paused');
    expect(domainReconcileState([row({ status: 'failed' })], REGISTRY, 'fixture')).toBe('incomplete');
  });
});

describe('actions', () => {
  test.each([
    [{ workKind: 'key_backfill', workKey: 'parents.id', revision: 0 }, true],
    [{ workKind: 'reference_reconcile', workKey: 'children.parent_id', revision: 7 }, true],
    [{ workKind: 'contract_gate', workKey: 'parents.id', revision: 0 }, false],
    [{ workKind: 'key_backfill', workKey: 'parents id', revision: 0 }, false],
    [{ workKind: 'key_backfill', workKey: 'parents.id', revision: -1 }, false],
    [{ workKind: 'key_backfill', workKey: 'parents.id', revision: '3' }, false],
    [{ workKind: 'key_backfill', workKey: 'parents.id', revision: 1.5 }, false],
    [{ workKind: 'key_backfill', workKey: 'parents.id' }, false],
    [{ workKind: 'key_backfill', workKey: 'parents.id', revision: 0, status: 'complete' }, false],
    [[], false], [null, false],
  ])('parses %j: %s', (body, valid) => {
    expect(parseUpgradeWorkAction(body) !== null).toBe(valid);
  });

  function transactional(changed, current) {
    const client = { query: jest.fn(async text => {
      if (text.startsWith('UPDATE')) return { rows: changed ? [changed] : [] };
      if (text.startsWith('SELECT')) return { rows: current ? [current] : [] };
      return { rows: [] };
    }) };
    return { client, withTransaction: jest.fn(async fn => fn(client)) };
  }
  const action = { workKind: 'key_backfill', workKey: 'parents.id', revision: 2 };

  test('pause is a compare-and-set on the revision shown, in a bounded transaction', async () => {
    const db = transactional(saved({ status: 'paused', reason_id: 'paused_by_administrator', revision: '3' }));
    const result = await setUpgradeWorkPaused({ database: db, registry: REGISTRY, action, paused: true });
    expect(result).toMatchObject({ outcome: 'changed', work: { status: 'paused', revision: 3 } });
    const [setStatement, lockStatement, update] = db.client.query.mock.calls;
    expect([setStatement[0], lockStatement[0]]).toEqual(["SET LOCAL statement_timeout = '5s'", "SET LOCAL lock_timeout = '3s'"]);
    expect(update[0]).toContain('AND revision = $3');
    expect(update[1]).toEqual(['key_backfill', 'parents.id', 2, true, ['pending', 'running']]);
  });

  test('resume accepts paused or failed rows only', async () => {
    const db = transactional(saved({ status: 'running', revision: '3' }));
    await setUpgradeWorkPaused({ database: db, registry: REGISTRY, action, paused: false });
    expect(db.client.query.mock.calls[2][1]).toEqual(['key_backfill', 'parents.id', 2, false, ['paused', 'failed']]);
  });

  test.each([
    [true, saved({ status: 'paused', revision: '5' }), 'unchanged'],
    [true, saved({ status: 'running', revision: '5' }), 'conflict'],
    [false, saved({ status: 'running', revision: '5' }), 'unchanged'],
    [false, saved({ status: 'paused', revision: '5' }), 'conflict'],
    [false, saved({ status: 'complete', revision: '5', verified_at: AT, completed_at: AT }), 'conflict'],
    [true, null, 'not_found'],
  ])('an unapplied request (pause %s) on %j is %s', async (paused, current, outcome) => {
    const db = transactional(null, current);
    expect((await setUpgradeWorkPaused({ database: db, registry: REGISTRY, action, paused })).outcome).toBe(outcome);
  });

  test('work no enrolment names cannot be changed', async () => {
    const db = transactional(saved());
    expect(await setUpgradeWorkPaused({ database: db, registry: REGISTRY, action: { ...action, workKey: 'retired.id' }, paused: true }))
      .toEqual({ outcome: 'not_found', work: null });
    expect(db.withTransaction).not.toHaveBeenCalled();
  });
});

describe('the hold assessment and reconciliation', () => {
  const LICENCE = '-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0';
  const CONTRACT = '20991231_000000_fixture_contract.sql';
  const FIRST = '20261222_120000_add_backfill_uuidv7_constructor.sql';

  // `tighten` requires exactly what it lists; `contract` always adds its own domain and a backup.
  function fixture({ header = 'class=tighten domain=fixture requires=reconcile:fixture', ledger = [FIRST], rows = [], gateRows = [], later = {} } = {}) {
    const statements = [];
    const client = {
      query: jest.fn(async text => {
        statements.push(text);
        if (text.includes("to_regclass('public.schema_migrations')")) return { rows: [{ ledger: ledger ? 'schema_migrations' : null }] };
        if (text.includes('now() AS db_now')) return { rows: [{ db_now: AT }] };
        if (text.includes("work_kind = 'contract_gate'")) return { rows: gateRows };
        if (text.includes("work_kind = 'pre_contract_dump'")) return { rows: [] };
        if (text.includes("work_kind = 'pre_contract_restore'")) return { rows: [] };
        if (text.includes('FROM public.schema_migrations')) return { rows: (ledger ?? []).map(filename => ({ filename })) };
        if (text.includes("to_regclass('public.schema_upgrade_work')")) return { rows: [{ present: true }] };
        if (text.includes('FROM public.schema_upgrade_work')) return { rows };
        return { rows: [] };
      }),
      release: jest.fn(),
      on: jest.fn(), off: jest.fn(), removeListener: jest.fn(),
    };
    const file = text => `${LICENCE}\n-- classifarr-migration: ${text}\nSELECT 1;\n`;
    const files = { [CONTRACT]: file(header), ...Object.fromEntries(Object.entries(later).map(([name, text]) => [name, file(text)])) };
    const runner = { getMigrationFiles: () => [FIRST, ...Object.keys(files)], migrationsDir: '/fixed', path: { join: (...parts) => parts.join('/') },
      fs: { readFileSync: file => files[String(file).split('/').at(-1)] } };
    const readDumpEvidence = jest.fn(async () => ({ status: 'none', readable: true, evidence: null, stale: null, dumps: [] }));
    const assess = () => assessUpgradeHold({ database: { pool: { connect: async () => client } }, registry: REGISTRY,
      runnerFactory: () => runner, readServerVersion: async () => describeServerVersion(180004), readDumpEvidence });
    return { assess, statements, client, readDumpEvidence };
  }
  const complete = kind => saved({ work_kind: kind, work_key: kind === 'key_backfill' ? 'parents.id' : 'children.parent_id',
    status: 'complete', verified_at: AT, completed_at: AT });

  test('a pending gated file on an unreconciled domain holds with reconcile_incomplete', async () => {
    const s = fixture();
    expect((await s.assess()).reasons).toEqual(['reconcile_incomplete']);
    expect(s.statements[0]).toBe('BEGIN READ ONLY');
    expect(s.statements.some(text => /^\s*(UPDATE|INSERT|DELETE)/.test(text))).toBe(false);
  });

  test('a paused enrolment holds with reconcile_paused; a reconciled domain does not hold', async () => {
    expect((await fixture({ rows: [saved({ status: 'paused' })] }).assess()).reasons).toEqual(['reconcile_paused']);
    expect((await fixture({ rows: [complete('key_backfill'), complete('reference_reconcile')] }).assess()).reasons).toEqual([]);
  });

  test('a contract file requires its own domain reconciled and a backup even when its header lists neither', async () => {
    const s = fixture({ header: 'class=contract domain=fixture' });
    const result = await s.assess();
    expect(result.reasons).toEqual(['reconcile_incomplete', 'dump_required']);
    expect(result.dump).toMatchObject({ heldBefore: CONTRACT, domain: 'fixture' });
    const ready = fixture({ header: 'class=contract domain=fixture', rows: [complete('key_backfill'), complete('reference_reconcile')] });
    ready.readDumpEvidence.mockResolvedValue({ status: 'valid', readable: true, evidence: { kind: 'dump', id: 'x', createdAt: AT }, stale: null, dumps: [] });
    expect((await ready.assess()).reasons).toEqual([]);
  });

  test('only the next update holds: a later one, whose preparation may need this one applied first, does not', async () => {
    const later = { '20991231_000100_later_expand.sql': 'class=expand domain=later', '20991231_000200_later_contract.sql': 'class=contract domain=later' };
    const rows = [complete('key_backfill'), complete('reference_reconcile')];
    const s = fixture({ header: 'class=contract domain=fixture', rows, later });
    expect(await s.assess()).toMatchObject({ reasons: ['dump_required'], heldBefore: CONTRACT });
    // The next file is ungated: the later contract holds only once the runner reaches it.
    expect((await fixture({ header: 'class=expand domain=fixture', later }).assess()).reasons).toEqual([]);
  });

  test('the saved gate record of the held file adds its reason and is returned for the page', async () => {
    const gateRow = { work_key: CONTRACT, domain: 'fixture', status: 'cancelled', reason_id: 'operator_confirmation_required',
      attempts: 1, revision: '4', resume_after: {}, started_at: AT, updated_at: AT, completed_at: null, applied: false };
    const s = fixture({ header: 'class=tighten domain=fixture requires=reconcile:fixture', gateRows: [gateRow],
      rows: [complete('key_backfill'), complete('reference_reconcile')] });
    const result = await s.assess();
    expect(result.reasons).toEqual(['operator_confirmation_required']);
    expect(result.gate).toMatchObject({ workKind: 'contract_gate', workKey: CONTRACT, status: 'cancelled', revision: 4, attempts: 1 });
    expect(s.statements.some(text => /^\s*(UPDATE|INSERT|DELETE)/.test(text))).toBe(false);
  });

  test('no reconcile read without a gate, without a ledger, or for an ungated class', async () => {
    for (const options of [{ header: 'class=tighten domain=fixture requires=dump' }, { ledger: null }, { header: 'class=expand domain=fixture' }]) {
      const s = fixture(options);
      await s.assess();
      expect(s.statements.some(text => text.includes("work_kind IN ('key_backfill', 'reference_reconcile')"))).toBe(false);
    }
  });

  test('a gate that requires a backup reads only the backup row, inside the read-only transaction, and holds until evidence exists', async () => {
    const s = fixture({ header: 'class=tighten domain=fixture requires=dump' });
    const result = await s.assess();
    expect(result.reasons).toEqual(['dump_required']);
    expect(result.dump).toEqual(expect.objectContaining({ heldBefore: CONTRACT, domain: 'fixture', ledgerCount: 1,
      ledgerDigest: expect.stringMatching(/^[a-f0-9]{64}$/), evidence: { status: 'none', evidence: null } }));
    const dumpRead = s.statements.findIndex(text => text.includes("work_kind = 'pre_contract_dump'"));
    expect(dumpRead).toBeGreaterThan(0);
    expect(dumpRead).toBeLessThan(s.statements.indexOf('COMMIT'));
    expect(s.readDumpEvidence).toHaveBeenCalledWith(expect.objectContaining({
      identity: { heldBefore: CONTRACT, ledgerDigest: result.dump.ledgerDigest, ledgerCount: 1 }, attestation: null }));
  });

  test('valid backup evidence clears the backup hold; reconcile and backup gates combine', async () => {
    const s = fixture({ header: 'class=tighten domain=fixture requires=dump' });
    s.readDumpEvidence.mockResolvedValue({ status: 'valid', readable: true, evidence: { kind: 'dump', id: 'x', createdAt: AT }, stale: null, dumps: [] });
    expect((await s.assess()).reasons).toEqual([]);
    const both = fixture({ header: 'class=tighten domain=fixture requires=reconcile:fixture,dump' });
    expect((await both.assess()).reasons).toEqual(['reconcile_incomplete', 'dump_required']);
  });

  test('no backup target without a ledger, for an ungated class or without requires=dump', async () => {
    for (const options of [{ ledger: null, header: 'class=tighten domain=fixture requires=dump' }, { header: 'class=expand domain=fixture' }, {}]) {
      const s = fixture(options);
      expect((await s.assess()).dump).toBeNull();
      expect(s.readDumpEvidence).not.toHaveBeenCalled();
    }
  });
});

describe('re-opening a domain after a failed contract precondition', () => {
  test('only complete rows of the named domains go back to a verification, with a new revision', async () => {
    const query = jest.fn(async () => ({ rowCount: 2 }));
    await expect(reopenDomainReconcileWork({ database: { query }, registry: REGISTRY, domains: ['fixture'] })).resolves.toBe(2);
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain("WHERE status = 'complete'");
    expect(sql).toContain("SET status = 'running'");
    expect(sql).toContain("jsonb_build_object('phase', 'verify'");
    expect(sql).toContain('revision = revision + 1');
    expect(params).toEqual([['key_backfill', 'reference_reconcile'], ['parents.id', 'children.parent_id']]);
  });

  test('a domain with nothing enrolled re-opens nothing and writes nothing', async () => {
    const query = jest.fn();
    await expect(reopenDomainReconcileWork({ database: { query }, registry: REGISTRY, domains: ['other'] })).resolves.toBe(0);
    expect(query).not.toHaveBeenCalled();
  });
});