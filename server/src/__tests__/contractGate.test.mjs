/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import {
  CONTRACT_PRECONDITION_CHECKS, effectiveMigrationRequires, isUuidProgramMigration, parseContractPreconditionMessage,
  parseMigrationClassHeader, readMigrationGates,
} from '../config/migrationClass.mjs';
import { UPGRADE_HOLD_REASONS } from '../config/upgradeMaintenanceContract.mjs';
import { createReconcileRegistry } from '../services/uuidReconcile/registry.mjs';
import { buildDumpManifest, computeLedgerDigest, readPreContractEvidence } from '../services/preContractDump/manifest.mjs';
import {
  classifyContractFailure, ContractGateChangedError, contractGateReasons, contractGateRecordHold, createContractGate,
} from '../services/contractGate.mjs';
import {
  CONTRACT_FAILURE_KINDS, CONTRACT_GATE_MAX_ATTEMPTS, CONTRACT_GATE_RETRY_BACKOFF_MS, contractGateActionAvailability,
  contractGateRetryAt, presentApplyStatus, presentContractGate, summarizeApplyStep,
} from '../services/contractGateRecord.mjs';

const LICENCE = '-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0';
const header = line => parseMigrationClassHeader(`${LICENCE}\n-- classifarr-migration: ${line}\nSELECT 1;\n`).header;
const gatesFor = line => readMigrationGates(`${LICENCE}\n-- classifarr-migration: ${line}\nSELECT 1;\n`);

const NOW = new Date('2026-12-12T12:00:00.000Z');
const minutesAgo = minutes => new Date(NOW.getTime() - minutes * 60_000);
const FILE = '20990101_000200_pilot_contract.sql';
const LEDGER = ['20261222_120000_add_backfill_uuidv7_constructor.sql', '20261222_120100_add_schema_upgrade_work.sql'];
const DIGEST = computeLedgerDigest(LEDGER);
const REGISTRY = createReconcileRegistry([
  { referenceId: 'pilot_parent.id', domain: 'pilot', mode: 'fill_own_uid', table: 'pilot_parent', keyColumns: ['id'], uidColumn: 'uid' },
  { referenceId: 'pilot_child.parent_id', domain: 'pilot', mode: 'fill_reference', table: 'pilot_child', keyColumns: ['id'],
    uidColumn: 'parent_id_uid', sourceColumn: 'parent_id', target: { table: 'pilot_parent', legacyColumn: 'id', uidColumn: 'uid' },
    survivesTargetDeletion: false },
  { referenceId: 'other_parent.id', domain: 'other', mode: 'fill_own_uid', table: 'other_parent', keyColumns: ['id'], uidColumn: 'uid' },
]);

describe('effective requirements', () => {
  test('a contract file always requires its own domain reconciled and a backup, whether listed or not', () => {
    expect(effectiveMigrationRequires(header('class=contract domain=pilot'))).toEqual(['reconcile:pilot', 'dump']);
    expect(effectiveMigrationRequires(header('class=contract domain=pilot requires=dump'))).toEqual(['dump', 'reconcile:pilot']);
    expect(effectiveMigrationRequires(header('class=contract domain=pilot requires=reconcile:other')))
      .toEqual(['reconcile:other', 'reconcile:pilot', 'dump']);
    expect(effectiveMigrationRequires(header('class=contract domain=pilot requires=reconcile:pilot,dump')))
      .toEqual(['reconcile:pilot', 'dump']);
  });

  test('a rebuild file always requires a backup and never a reconcile domain', () => {
    expect(effectiveMigrationRequires(header('class=rebuild domain=pilot'))).toEqual(['dump']);
    expect(effectiveMigrationRequires(header('class=rebuild domain=pilot requires=dump'))).toEqual(['dump']);
    expect(gatesFor('class=rebuild domain=pilot')).toEqual({ header: expect.objectContaining({ migrationClass: 'rebuild', gated: true }),
      requires: ['dump'], reconcileDomains: [], dump: true });
    expect(gatesFor('class=rebuild domain=pilot requires=reconcile:pilot')).toBeNull();
  });

  test('a tighten file requires exactly what it lists; ungated classes require nothing', () => {
    expect(effectiveMigrationRequires(header('class=tighten domain=pilot'))).toEqual([]);
    expect(effectiveMigrationRequires(header('class=tighten domain=pilot requires=dump'))).toEqual(['dump']);
    expect(effectiveMigrationRequires(header('class=expand domain=pilot'))).toEqual([]);
    expect(effectiveMigrationRequires(header('class=additive'))).toEqual([]);
    expect(effectiveMigrationRequires(null)).toEqual([]);
  });

  test('readMigrationGates returns the gates of a gated file only', () => {
    expect(gatesFor('class=contract domain=pilot')).toEqual({ header: expect.objectContaining({ migrationClass: 'contract' }),
      requires: ['reconcile:pilot', 'dump'], reconcileDomains: ['pilot'], dump: true });
    expect(gatesFor('class=tighten domain=pilot requires=reconcile:other')).toMatchObject({ reconcileDomains: ['other'], dump: false });
    expect(gatesFor('class=expand domain=pilot')).toBeNull();
    expect(readMigrationGates(`${LICENCE}\nSELECT 'no header';\n`)).toBeNull();
  });

  test('no shipped migration file is gated, so the gate is a no-op for the packaged set', () => {
    const directory = path.resolve(import.meta.dirname, '../../../database/migrations');
    const files = fs.readdirSync(directory).filter(name => name.endsWith('.sql'));
    expect(files.length).toBeGreaterThan(300);
    const gated = files.filter(name => isUuidProgramMigration(name)
      && readMigrationGates(fs.readFileSync(path.join(directory, name), 'utf8')) !== null);
    expect(gated).toEqual([]);
  });
});

describe('the precondition message grammar', () => {
  test.each(CONTRACT_PRECONDITION_CHECKS)('reads check %s with its reference id and count', check => {
    expect(parseContractPreconditionMessage(`contract_precondition_failed reference=rag_logs.error_log_id check=${check} count=42`))
      .toEqual({ referenceId: 'rag_logs.error_log_id', check, count: 42 });
  });

  test('the parser knows exactly the listed checks', () => {
    expect(CONTRACT_PRECONDITION_CHECKS).toEqual(['uid_missing', 'reference_uid_missing', 'reference_uid_mismatch', 'reference_orphaned']);
    expect(parseContractPreconditionMessage('contract_precondition_failed reference=error_log.id check=uid count=1')).toBeNull();
  });

  test.each([
    'error_log.uid has 3 NULL rows',
    'contract_precondition_failed reference=Error_Log.id check=uid_missing count=3',
    'contract_precondition_failed reference=error_log check=uid_missing count=3',
    'contract_precondition_failed reference=error_log.id check=rows_wrong count=3',
    'contract_precondition_failed reference=error_log.id check=uid_missing count=0',
    'contract_precondition_failed reference=error_log.id check=uid_missing count=-1',
    'contract_precondition_failed reference=error_log.id check=uid_missing count=3 and more',
    ' contract_precondition_failed reference=error_log.id check=uid_missing count=3',
    'contract_precondition_failed reference=error_log.id check=uid_missing count=3\n',
  ])('never reads %j', message => {
    expect(parseContractPreconditionMessage(message)).toBeNull();
  });

  test('a non-string is not a message', () => {
    expect(parseContractPreconditionMessage(undefined)).toBeNull();
    expect(parseContractPreconditionMessage({ toString: () => 'contract_precondition_failed' })).toBeNull();
  });
});

describe('failure mapping', () => {
  const pgError = (code, message = 'x') => Object.assign(new Error(message), { code });

  test('SQLSTATE CF001 is a failed precondition with the reference id, check and count', () => {
    const error = pgError('CF001', 'contract_precondition_failed reference=pilot_child.parent_id check=reference_orphaned count=7');
    expect(classifyContractFailure(error)).toEqual({ reasonId: 'contract_precondition_failed', failure: 'precondition',
      sqlstate: 'CF001', referenceId: 'pilot_child.parent_id', check: 'reference_orphaned', count: 7 });
  });

  test('a CF001 message outside the grammar keeps only the SQLSTATE; the cause chain is followed', () => {
    const wrapped = new Error('Migration failed', { cause: pgError('CF001', 'private row data 123') });
    expect(classifyContractFailure(wrapped)).toEqual({ reasonId: 'contract_precondition_failed', failure: 'precondition',
      sqlstate: 'CF001', referenceId: null, check: null, count: null });
  });

  test.each([
    ['25P04', 'timeout'], ['57014', 'timeout'], ['55P03', 'lock_timeout'], ['40P01', 'database_busy'], ['40001', 'database_busy'],
    ['08006', 'connection_lost'], ['57P01', 'connection_lost'], ['42P01', 'sql_error'], ['23505', 'sql_error'],
  ])('SQLSTATE %s is a failed attempt (%s)', (code, failure) => {
    expect(classifyContractFailure(pgError(code))).toEqual({ reasonId: 'contract_attempt_failed', failure, sqlstate: code });
  });

  test('socket errors and a terminated client are a lost connection; anything else is an SQL error', () => {
    expect(classifyContractFailure(pgError('ECONNRESET')).failure).toBe('connection_lost');
    expect(classifyContractFailure(new Error('Connection terminated unexpectedly')).failure).toBe('connection_lost');
    expect(classifyContractFailure(new Error('boom'))).toEqual({ reasonId: 'contract_attempt_failed', failure: 'sql_error', sqlstate: null });
    expect(classifyContractFailure(null).failure).toBe('sql_error');
  });

  test('every reason and failure kind is a known id', () => {
    expect(UPGRADE_HOLD_REASONS).toEqual(expect.arrayContaining(['contract_precondition_failed', 'contract_attempt_failed',
      'operator_confirmation_required']));
    expect(CONTRACT_FAILURE_KINDS).toEqual(['precondition', 'timeout', 'lock_timeout', 'database_busy', 'connection_lost',
      'sql_error', 'interrupted']);
  });
});

/** A saved gate record as `presentContractGate` returns it. */
const record = (overrides = {}) => presentContractGate({ work_key: FILE, domain: 'pilot', status: 'pending', reason_id: null,
  attempts: 0, revision: 1, resume_after: {}, started_at: null, updated_at: NOW, completed_at: null, applied: false, ...overrides });
const failed = (attempts, minutes, extra = {}) => record({ status: 'failed', reason_id: 'contract_attempt_failed', attempts,
  updated_at: minutesAgo(minutes), resume_after: { failure: 'timeout', sqlstate: '57014' }, ...extra });

describe('the saved record and its hold', () => {
  test('an unknown saved failure field or reason is never shown', () => {
    const gate = record({ status: 'failed', reason_id: 'private text', resume_after: { failure: 'precondition', sqlstate: 'CF001',
      referenceId: 'pilot_parent.id', check: 'uid_missing', count: 3, message: 'secret' } });
    expect(gate).toMatchObject({ reasonId: 'contract_attempt_failed', failure: 'precondition', referenceId: 'pilot_parent.id',
      check: 'uid_missing', count: 3 });
    expect(gate).not.toHaveProperty('message');
    expect(record({ resume_after: { failure: 'timeout', referenceId: 'pilot_parent.id', count: 3 } }))
      .toMatchObject({ failure: 'timeout', referenceId: null, count: null });
  });

  test('automatic retries wait 60 s then 120 s by the database clock; the third failure waits for Retry', () => {
    expect(CONTRACT_GATE_MAX_ATTEMPTS).toBe(3);
    expect(CONTRACT_GATE_RETRY_BACKOFF_MS).toEqual([60_000, 120_000]);
    expect(contractGateRetryAt(failed(1, 0))).toBe(new Date(NOW.getTime() + 60_000).toISOString());
    expect(contractGateRetryAt(failed(2, 0))).toBe(new Date(NOW.getTime() + 120_000).toISOString());
    expect(contractGateRetryAt(failed(3, 0))).toBeNull();
    expect(contractGateRecordHold(failed(1, 0.5), { dbNow: NOW })).toBe('contract_attempt_failed');
    expect(contractGateRecordHold(failed(1, 1.1), { dbNow: NOW })).toBeNull();
    expect(contractGateRecordHold(failed(2, 1.1), { dbNow: NOW })).toBe('contract_attempt_failed');
    expect(contractGateRecordHold(failed(3, 600), { dbNow: NOW })).toBe('contract_attempt_failed');
    // An unreadable clock holds rather than retries.
    expect(contractGateRecordHold(failed(1, 5), { dbNow: null })).toBe('contract_attempt_failed');
  });

  test('a record left running is an interrupted attempt that counts', () => {
    const running = record({ status: 'running', attempts: 2, updated_at: minutesAgo(1) });
    expect(contractGateRecordHold(running, { dbNow: NOW })).toBe('contract_attempt_failed');
    expect(contractGateRecordHold(record({ status: 'running', attempts: 3, updated_at: minutesAgo(60) }), { dbNow: NOW }))
      .toBe('contract_attempt_failed');
    expect(presentApplyStatus(running)).toMatchObject({ status: 'failed', failure: 'interrupted', attempts: 2,
      waitingForAdministrator: false, retryAt: new Date(minutesAgo(1).getTime() + 120_000).toISOString() });
  });

  test('a failed precondition holds until its domains are reconciled again, then retries without a wait', () => {
    const precondition = record({ status: 'failed', reason_id: 'contract_precondition_failed', attempts: 1, updated_at: NOW,
      resume_after: { failure: 'precondition', sqlstate: 'CF001' } });
    expect(contractGateRecordHold(precondition, { dbNow: NOW, domainsReconciled: false })).toBe('contract_precondition_failed');
    expect(contractGateRecordHold(precondition, { dbNow: NOW, domainsReconciled: true })).toBeNull();
    expect(contractGateRecordHold({ ...precondition, attempts: 3 }, { dbNow: NOW, domainsReconciled: true }))
      .toBe('contract_precondition_failed');
  });

  test('cancelled waits for confirmation; pending and complete do not hold', () => {
    expect(contractGateRecordHold(record({ status: 'cancelled', reason_id: 'operator_confirmation_required' }), { dbNow: NOW }))
      .toBe('operator_confirmation_required');
    expect(contractGateRecordHold(record(), { dbNow: NOW })).toBeNull();
    expect(contractGateRecordHold(null, { dbNow: NOW })).toBeNull();
  });

  test('Cancel applies while the update waits to be applied or retried; Retry once cancelled or failed', () => {
    expect(contractGateActionAvailability(record())).toEqual({ cancel: true, retry: false });
    expect(contractGateActionAvailability(failed(1, 0))).toEqual({ cancel: true, retry: true });
    expect(contractGateActionAvailability(failed(3, 0))).toEqual({ cancel: false, retry: true });
    expect(contractGateActionAvailability(record({ status: 'cancelled' }))).toEqual({ cancel: false, retry: true });
    expect(contractGateActionAvailability(record({ status: 'complete', applied: true }))).toEqual({ cancel: false, retry: false });
    expect(contractGateActionAvailability(null)).toEqual({ cancel: false, retry: false });
  });

  test('the apply step and status name the reason id, attempts and the time it was applied', () => {
    expect(summarizeApplyStep(null)).toEqual({ id: 'apply', status: 'pending', progress: null, updatedAt: null, lastError: null });
    expect(summarizeApplyStep(failed(3, 0))).toEqual({ id: 'apply', status: 'failed', progress: null, updatedAt: NOW.toISOString(),
      lastError: { reasonId: 'contract_attempt_failed', at: NOW.toISOString() } });
    expect(presentApplyStatus(failed(3, 0))).toEqual({ workKind: 'contract_gate', workKey: FILE, revision: 1, status: 'failed',
      reasonId: 'contract_attempt_failed', attempts: 3, maxAttempts: 3, failure: 'timeout', sqlstate: '57014', referenceId: null,
      check: null, count: null, retryAt: null, waitingForAdministrator: true, updatedAt: NOW.toISOString(), appliedAt: null });
    const applied = record({ status: 'complete', applied: true, completed_at: NOW, attempts: 1 });
    expect(presentApplyStatus(applied)).toMatchObject({ status: 'complete', appliedAt: NOW.toISOString() });
    expect(presentApplyStatus(null)).toBeNull();
  });
});

describe('contractGateReasons', () => {
  const contract = gatesFor('class=contract domain=pilot');
  const tighten = gatesFor('class=tighten domain=pilot requires=dump');
  const complete = key => ({ workKind: key.endsWith('.id') ? 'key_backfill' : 'reference_reconcile', workKey: key, status: 'complete',
    saved: true, verifiedAt: NOW.toISOString() });
  const reconciled = [complete('pilot_parent.id'), complete('pilot_child.parent_id')];
  const valid = { evidenceStatus: 'valid', row: null };
  const reasons = options => contractGateReasons({ requires: contract.requires, registry: REGISTRY, dbNow: NOW, ...options });

  test('met: every requirement holds and the record does not hold', () => {
    expect(reasons({ work: reconciled, dump: valid })).toEqual([]);
    expect(reasons({ work: reconciled, dump: valid, record: record() })).toEqual([]);
  });

  test.each([
    ['nothing reconciled', { work: [], dump: valid }, ['reconcile_incomplete']],
    ['one enrolment still running', { work: [reconciled[0], { ...reconciled[1], status: 'running' }], dump: valid }, ['reconcile_incomplete']],
    ['an administrator paused it', { work: [reconciled[0], { ...reconciled[1], status: 'paused' }], dump: valid }, ['reconcile_paused']],
    ['no backup evidence', { work: reconciled, dump: { evidenceStatus: 'none', row: null } }, ['dump_required']],
    ['only stale evidence', { work: reconciled, dump: { evidenceStatus: 'stale', row: null } }, ['dump_stale']],
    ['a complete backup row without evidence on disk', { work: reconciled,
      dump: { evidenceStatus: 'none', row: { status: 'complete', evidence: 'dump', reasonId: null } } }, ['dump_required']],
    ['the backup was cancelled', { work: reconciled, dump: { evidenceStatus: 'none', row: { status: 'cancelled' } } }, ['dump_cancelled']],
    ['the update was cancelled', { work: reconciled, dump: valid, record: record({ status: 'cancelled' }) }, ['operator_confirmation_required']],
    ['everything at once', { work: [], dump: { evidenceStatus: 'none', row: null }, record: record({ status: 'cancelled' }) },
      ['reconcile_incomplete', 'dump_required', 'operator_confirmation_required']],
  ])('unmet: %s', (_name, options, expected) => {
    expect(reasons(options)).toEqual(expected);
  });

  test('a tighten file is held only by what it lists', () => {
    expect(contractGateReasons({ requires: tighten.requires, registry: REGISTRY, work: [], dump: valid, dbNow: NOW })).toEqual([]);
    expect(contractGateReasons({ requires: [], registry: REGISTRY, dbNow: NOW })).toEqual([]);
  });

  test('a rebuild file is held for its backup and the saved record, never for reconcile work', () => {
    const rebuild = gatesFor('class=rebuild domain=pilot');
    const rebuildReasons = options => contractGateReasons({ requires: rebuild.requires, registry: REGISTRY, dbNow: NOW, ...options });
    expect(rebuildReasons({ work: [], dump: valid })).toEqual([]);
    expect(rebuildReasons({ work: [], dump: { evidenceStatus: 'none', row: null } })).toEqual(['dump_required']);
    expect(rebuildReasons({ work: [], dump: valid, record: record({ status: 'cancelled' }) })).toEqual(['operator_confirmation_required']);
  });

  test('a domain with nothing enrolled never counts as reconciled', () => {
    expect(contractGateReasons({ requires: ['reconcile:empty'], registry: REGISTRY, dbNow: NOW })).toEqual(['reconcile_incomplete']);
  });
});

/**
 * The gate's own transaction against an in-memory schema_upgrade_work: the SQL the gate and
 * the readers it calls send, nothing else (an unexpected statement fails the test).
 */
function gateDatabase({ present = true, ledger = LEDGER, gate = null, work = [], dumpRow = null, dbNow = NOW } = {}) {
  const state = { gate: gate ? { ...gate } : null, statements: [] };
  const row = () => (state.gate ? [{ ...state.gate }] : []);
  const query = jest.fn(async (sql, params = []) => {
    state.statements.push(sql);
    if (sql.startsWith('SET LOCAL')) return { rows: [] };
    if (sql.includes('now() AS db_now')) return { rows: [{ present, db_now: dbNow }] };
    if (sql.includes("to_regclass('public.schema_upgrade_work') IS NOT NULL AS present")) return { rows: [{ present }] };
    if (sql === 'SELECT filename FROM public.schema_migrations') return { rows: ledger.map(filename => ({ filename })) };
    if (sql.startsWith('INSERT INTO public.schema_upgrade_work') && sql.includes("'contract_gate'")) {
      state.gate ??= { work_key: params[0], domain: params[1], status: 'pending', reason_id: null, attempts: 0, revision: 0,
        resume_after: {}, started_at: null, updated_at: dbNow, completed_at: null, applied: false };
      return { rows: [] };
    }
    if (sql.startsWith('WITH started AS')) {
      state.gate = { ...state.gate, status: 'running', reason_id: null, attempts: state.gate.attempts + 1,
        revision: state.gate.revision + 1, resume_after: {}, started_at: dbNow, updated_at: dbNow };
      return { rows: row() };
    }
    if (sql.startsWith('UPDATE public.schema_upgrade_work SET reason_id = $2')) {
      state.gate = { ...state.gate, reason_id: params[1] };
      return { rowCount: 1 };
    }
    if (sql.includes("SET status = 'failed', reason_id = 'contract_attempt_failed'")) {
      state.gate = { ...state.gate, status: 'failed', reason_id: 'contract_attempt_failed', resume_after: JSON.parse(params[1]),
        revision: state.gate.revision + 1 };
      return { rowCount: 1 };
    }
    if (sql.includes("w.work_kind = 'contract_gate'")) return { rows: row() };
    if (sql.includes("work_kind IN ('key_backfill', 'reference_reconcile')")) return { rows: work };
    if (sql.includes("work_kind = 'pre_contract_dump'")) return { rows: dumpRow ? [dumpRow] : [] };
    throw new Error(`unexpected statement: ${sql}`);
  });
  return { client: { query }, state };
}

/** In-memory backup directory with the listed manifests (and their dump files). */
function memoryStorage(manifests) {
  const files = {};
  for (const manifest of manifests) {
    files[`${manifest.dumpId}.manifest.json`] = manifest;
    files[`${manifest.dumpId}.dump`] = manifest.bytes;
  }
  return {
    list: async () => Object.keys(files).sort().map(name => {
      const [id, ...rest] = name.split('.');
      return { name, id, kind: rest.join('.') === 'manifest.json' ? 'manifest' : 'dump' };
    }),
    readJson: async name => files[name] ?? null,
    stat: async name => (files[name] === undefined ? null : { bytes: files[name] }),
  };
}

const manifest = (overrides = {}) => buildDumpManifest({ dumpId: 'pcd-20261212T115500Z-0a1b2c3d', createdAt: minutesAgo(5).toISOString(),
  completedAt: minutesAgo(5).toISOString(),
  bytes: 4096, sha256: 'f'.repeat(64), serverVersionNum: 180004, pgDumpVersion: '18.4', databaseBytes: 1_000_000,
  ledgerCount: LEDGER.length, ledgerDigest: DIGEST, heldBefore: FILE, buildRevision: 'unknown', tableDataEntries: 4,
  verification: { list: 'ok', readThrough: 'ok' }, ...overrides });

const workRow = (key, status = 'complete') => ({ work_kind: key.endsWith('.id') ? 'key_backfill' : 'reference_reconcile', work_key: key,
  domain: 'pilot', status, rows_total: '1', rows_done: '1', rows_unresolved: '0', reason_id: null, attempts: 0, revision: '3',
  verified_at: status === 'complete' ? NOW : null, started_at: NOW, updated_at: NOW, completed_at: status === 'complete' ? NOW : null });
const RECONCILED = [workRow('pilot_parent.id'), workRow('pilot_child.parent_id')];

const attestationRow = (overrides = {}, saved = {}) => ({ work_key: FILE, domain: 'pilot', status: 'complete', reason_id: null,
  attempts: 0, revision: 2, started_at: NOW, updated_at: NOW, completed_at: NOW,
  resume_after: { ledgerDigest: DIGEST, ledgerCount: LEDGER.length, evidence: 'attestation',
    attestationId: 'pca-20261212T115000Z-0a1b2c3d', attestedAt: minutesAgo(10).toISOString(),
    attestedBy: { userId: '1', username: 'admin' }, unavailableReason: 'dump_tools_unavailable', buildRevision: 'unknown', ...saved },
  ...overrides });

describe('the runner gate admission', () => {
  const contract = gatesFor('class=contract domain=pilot');
  const admitWith = async ({ manifests = [], ...database } = {}, gates = contract) => {
    const db = gateDatabase(database);
    const readEvidence = jest.fn(options => readPreContractEvidence({ storage: memoryStorage(manifests), ...options }));
    const gate = createContractGate({ registry: REGISTRY, readEvidence, now: () => NOW });
    const result = await gate.admit(db.client, { filename: FILE, gates });
    return { result, state: db.state, readEvidence };
  };

  test('met: a verified dump on disk for this file and ledger, both domains reconciled; the attempt is counted first', async () => {
    const { result, state, readEvidence } = await admitWith({ work: RECONCILED, manifests: [manifest()] });
    expect(result).toEqual({ proceed: true, revision: 1, attempts: 1 });
    expect(state.gate).toMatchObject({ status: 'running', attempts: 1, revision: 1 });
    expect(readEvidence).toHaveBeenCalledWith({ identity: { heldBefore: FILE, ledgerDigest: DIGEST, ledgerCount: LEDGER.length },
      attestation: null, now: NOW });
    // Bounded: the gate's own transaction sets its limits before anything else.
    expect(state.statements.slice(0, 2)).toEqual(["SET LOCAL statement_timeout = '5s'", "SET LOCAL lock_timeout = '3s'"]);
  });

  test('default requirements apply to a contract header that lists none', async () => {
    const { result, state } = await admitWith();
    expect(result).toEqual({ proceed: false, reasons: ['reconcile_incomplete', 'dump_required'] });
    expect(state.gate).toMatchObject({ status: 'pending', reason_id: 'reconcile_incomplete', attempts: 0, revision: 0 });
  });

  test('a stale dump holds with dump_stale', async () => {
    const { result } = await admitWith({ work: RECONCILED, manifests: [manifest({ completedAt: minutesAgo(61).toISOString() })] });
    expect(result.reasons).toEqual(['dump_stale']);
  });

  test('a ledger changed after the dump holds: the dump and its row no longer describe this database', async () => {
    const changed = [...LEDGER, '20990101_000100_pilot_expand.sql'];
    const row = attestationRow();
    const { result, readEvidence } = await admitWith({ ledger: changed, work: RECONCILED, manifests: [manifest()], dumpRow: row });
    expect(result.reasons).toEqual(['dump_required']);
    expect(readEvidence).toHaveBeenCalledWith(expect.objectContaining({ attestation: null,
      identity: expect.objectContaining({ ledgerDigest: computeLedgerDigest(changed) }) }));
  });

  test('a valid attestation saved in the backup row admits the update', async () => {
    const { result } = await admitWith({ work: RECONCILED, dumpRow: attestationRow() });
    expect(result).toMatchObject({ proceed: true, attempts: 1 });
  });

  test.each([
    ['too old', attestationRow({}, { attestedAt: minutesAgo(90).toISOString() }), 'dump_stale'],
    ['unparseable', attestationRow({}, { attestationId: 'not-an-id' }), 'dump_required'],
    ['for another update', attestationRow({ work_key: '20990101_000300_other_contract.sql' }), 'dump_required'],
    ['not complete', attestationRow({ status: 'pending' }), 'dump_required'],
  ])('an attestation that is %s does not admit it', async (_name, dumpRow, reason) => {
    const { result } = await admitWith({ work: RECONCILED, dumpRow });
    expect(result).toEqual({ proceed: false, reasons: [reason] });
  });

  test('a complete backup row alone is never trusted: the manifest must be on disk', async () => {
    const dumpRow = attestationRow({}, { evidence: 'dump', attestationId: null, attestedAt: null, attestedBy: null,
      unavailableReason: null, dumpId: 'pcd-20261212T115500Z-0a1b2c3d', bytes: 4096 });
    const { result } = await admitWith({ work: RECONCILED, dumpRow });
    expect(result.reasons).toEqual(['dump_required']);
  });

  test('an administrator pause holds even with a valid dump', async () => {
    const { result } = await admitWith({ work: [RECONCILED[0], workRow('pilot_child.parent_id', 'paused')], manifests: [manifest()] });
    expect(result.reasons).toEqual(['reconcile_paused']);
  });

  test('the saved record holds: cancelled, waiting for Retry, or inside the retry wait', async () => {
    const saved = overrides => ({ work_key: FILE, domain: 'pilot', status: 'failed', reason_id: 'contract_attempt_failed',
      attempts: 1, revision: 5, resume_after: { failure: 'timeout' }, started_at: NOW, updated_at: NOW, completed_at: null,
      applied: false, ...overrides });
    const ready = { work: RECONCILED, manifests: [manifest()] };
    expect((await admitWith({ ...ready, gate: saved({ status: 'cancelled', reason_id: 'operator_confirmation_required' }) })).result.reasons)
      .toEqual(['operator_confirmation_required']);
    expect((await admitWith({ ...ready, gate: saved({ attempts: 3, updated_at: minutesAgo(600) }) })).result.reasons)
      .toEqual(['contract_attempt_failed']);
    expect((await admitWith({ ...ready, gate: saved({ updated_at: minutesAgo(0.5) }) })).result.reasons).toEqual(['contract_attempt_failed']);
    const after = await admitWith({ ...ready, gate: saved({ updated_at: minutesAgo(2) }) });
    expect(after.result).toEqual({ proceed: true, revision: 6, attempts: 2 });
  });

  test('an attempt left running is saved as interrupted and counts toward the cap', async () => {
    const running = { work_key: FILE, domain: 'pilot', status: 'running', reason_id: null, attempts: 1, revision: 4, resume_after: {},
      started_at: NOW, updated_at: minutesAgo(0.2), completed_at: null, applied: false };
    const { result, state } = await admitWith({ work: RECONCILED, manifests: [manifest()], gate: running });
    expect(result.reasons).toEqual(['contract_attempt_failed']);
    expect(state.gate).toMatchObject({ status: 'failed', reason_id: 'contract_attempt_failed', resume_after: { failure: 'interrupted' },
      revision: 5, attempts: 1 });
  });

  test('a tighten file that lists only a backup never reads reconcile work', async () => {
    const { result, state } = await admitWith({ manifests: [manifest()] }, gatesFor('class=tighten domain=pilot requires=dump'));
    expect(result).toMatchObject({ proceed: true });
    expect(state.statements.some(sql => sql.includes("'key_backfill', 'reference_reconcile'"))).toBe(false);
  });

  test('a schema without the work table is a packaging defect, not a hold', async () => {
    await expect(admitWith({ present: false })).rejects.toThrow('contract_gate_work_table_missing');
  });
});

describe('the gate inside and after the file transaction', () => {
  const contract = gatesFor('class=contract domain=pilot');

  test('lockForApply refuses a record that changed after admission', async () => {
    const at = status => ({ query: async () => ({ rows: [{ work_key: FILE, domain: 'pilot', status, reason_id: null, attempts: 1,
      revision: 3, resume_after: {}, started_at: NOW, updated_at: NOW, completed_at: null, applied: false }] }) });
    const gate = createContractGate({ registry: REGISTRY });
    await expect(gate.lockForApply(at('running'), { filename: FILE, revision: 3 })).resolves.toBeUndefined();
    await expect(gate.lockForApply(at('running'), { filename: FILE, revision: 2 })).rejects.toBeInstanceOf(ContractGateChangedError);
    await expect(gate.lockForApply(at('cancelled'), { filename: FILE, revision: 3 }))
      .rejects.toMatchObject({ reasonId: 'operator_confirmation_required' });
  });

  test('markApplied completes the record in the file transaction or refuses the commit', async () => {
    const gate = createContractGate({ registry: REGISTRY });
    const query = jest.fn(async () => ({ rowCount: 1 }));
    await gate.markApplied({ query }, { filename: FILE, revision: 3 });
    expect(query.mock.calls[0][0]).toContain("SET status = 'complete'");
    expect(query.mock.calls[0][1]).toEqual([FILE, 3]);
    await expect(gate.markApplied({ query: async () => ({ rowCount: 0 }) }, { filename: FILE, revision: 3 }))
      .rejects.toBeInstanceOf(ContractGateChangedError);
  });

  test('a failed precondition is saved and re-opens the file domain and the named reference domain', async () => {
    const statements = [];
    const query = jest.fn(async (sql, params) => { statements.push({ sql, params }); return { rowCount: 1 }; });
    const gate = createContractGate({ registry: REGISTRY });
    const failure = classifyContractFailure(Object.assign(new Error(
      'contract_precondition_failed reference=other_parent.id check=uid_missing count=2'), { code: 'CF001' }));
    await expect(gate.recordFailure({ query }, { filename: FILE, gates: contract, revision: 3, failure })).resolves.toEqual({ reopened: 1 });
    const saved = statements.find(entry => entry.sql.includes("SET status = 'failed', reason_id = $3"));
    expect(saved.params.slice(0, 3)).toEqual([FILE, 3, 'contract_precondition_failed']);
    expect(JSON.parse(saved.params[3])).toEqual({ failure: 'precondition', sqlstate: 'CF001', referenceId: 'other_parent.id',
      check: 'uid_missing', count: 2 });
    const reopen = statements.find(entry => entry.sql.includes("jsonb_build_object('phase', 'verify'"));
    expect(reopen.params).toEqual([['key_backfill', 'reference_reconcile', 'key_backfill'],
      ['pilot_parent.id', 'pilot_child.parent_id', 'other_parent.id']]);
  });

  test('any other failure is saved without re-opening reconcile work', async () => {
    const statements = [];
    const query = jest.fn(async sql => { statements.push(sql); return { rowCount: 1 }; });
    const gate = createContractGate({ registry: REGISTRY });
    const failure = classifyContractFailure(Object.assign(new Error('canceling statement'), { code: '57014' }));
    await expect(gate.recordFailure({ query }, { filename: FILE, gates: contract, revision: 3, failure })).resolves.toEqual({ reopened: 0 });
    expect(statements.some(sql => sql.includes("'phase', 'verify'"))).toBe(false);
  });
});
