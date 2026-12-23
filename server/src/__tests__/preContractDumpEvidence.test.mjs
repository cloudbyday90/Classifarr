/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import {
  ATTESTATION_STATEMENT, buildAttestation, buildDumpManifest, computeLedgerDigest, isAttestationValidForContract,
  isDumpValidForContract, parseDumpManifest, PRE_CONTRACT_EVIDENCE_FRESHNESS_MS, readBuildRevision, readPreContractEvidence,
} from '../services/preContractDump/manifest.mjs';
import { attestationFromWorkRow, attestationRowFields, isAttestationConfirmation, newPreContractAttestation }
  from '../services/preContractDump/attestation.mjs';
import { assessDiskAdmission, dumpTimeLimitMs, requiredDumpBytes } from '../services/preContractDump/diskAdmission.mjs';
import { MAX_KEPT_PRE_CONTRACT_DUMPS, oldestDeletableByAdministrator, planDumpRetention, PRE_CONTRACT_DUMP_SOAK_DAYS }
  from '../services/preContractDump/retention.mjs';
import {
  DUMP_HOLD_REASONS, DUMP_PRECONDITION_REASONS, DUMP_RETRY_BACKOFF_MS, dumpHoldReason, MAX_DUMP_ATTEMPTS,
  PRE_CONTRACT_DUMP_REASONS, PreContractDumpError,
} from '../services/preContractDump/reasons.mjs';
import { UPGRADE_HOLD_REASONS } from '../config/upgradeMaintenanceContract.mjs';
import { presentDumpWork, readResumeAfter, writeResumeAfter } from '../services/preContractDump/workRow.mjs';

const GIB = 1024 ** 3;
const NOW = new Date('2026-12-11T12:00:00.000Z');
const HELD = '20990101_000000_contract.sql';
const LEDGER = ['20240101_000000_a.sql', '20240102_000000_b.sql'];
const DIGEST = computeLedgerDigest(LEDGER);
const IDENTITY = Object.freeze({ heldBefore: HELD, ledgerDigest: DIGEST, ledgerCount: 2 });
const minutesAgo = minutes => new Date(NOW.getTime() - minutes * 60_000).toISOString();

function manifestFields(overrides = {}) {
  return {
    dumpId: 'pcd-20261211T115500Z-0a1b2c3d', createdAt: minutesAgo(5), completedAt: overrides.createdAt ?? minutesAgo(5), bytes: 4096, sha256: 'f'.repeat(64),
    serverVersionNum: 180004, pgDumpVersion: '18.4', databaseBytes: 10_000_000, ledgerCount: 2, ledgerDigest: DIGEST,
    heldBefore: HELD, buildRevision: 'unknown', tableDataEntries: 12, verification: { list: 'ok', readThrough: 'ok' },
    ...overrides,
  };
}

describe('ledger identity and build revision', () => {
  test('the ledger digest ignores order and database collation, and changes with any file', () => {
    expect(computeLedgerDigest([...LEDGER].reverse())).toBe(DIGEST);
    expect(computeLedgerDigest(['B.sql', 'a.sql'])).toBe(computeLedgerDigest(['a.sql', 'B.sql']));
    expect(computeLedgerDigest([...LEDGER, '20240103_000000_c.sql'])).not.toBe(DIGEST);
    expect(DIGEST).toMatch(/^[a-f0-9]{64}$/);
  });

  test('only a full commit id is kept as the build revision', () => {
    expect(readBuildRevision({ CLASSIFARR_BUILD_REVISION: 'a'.repeat(40) })).toBe('a'.repeat(40));
    expect(readBuildRevision({ CLASSIFARR_BUILD_REVISION: 'main' })).toBe('unknown');
    expect(readBuildRevision({})).toBe('unknown');
  });
});

describe('isDumpValidForContract', () => {
  const manifest = buildDumpManifest(manifestFields());
  const file = { bytes: 4096 };
  test('a verified, current dump for the gated file about to run is valid', () => {
    expect(isDumpValidForContract({ manifest, file, identity: IDENTITY, now: NOW })).toEqual({ valid: true, reason: null });
  });

  test.each([
    ['manifest_invalid', { manifest: { ...manifest, extra: true } }],
    ['manifest_invalid', { manifest: null }],
    ['manifest_invalid', { manifest: { ...manifest, bytes: 0 } }],
    ['manifest_invalid', { manifest: { ...manifest, contract: 'other' } }],
    ['unverified', { manifest: { ...manifest, verification: { list: 'ok', readThrough: 'failed' } } }],
    ['unverified', { manifest: { ...manifest, verification: { list: 'failed', readThrough: 'ok' } } }],
    ['file_missing', { file: null }],
    ['length_mismatch', { file: { bytes: 4095 } }],
    ['ledger_changed', { identity: { ...IDENTITY, ledgerDigest: computeLedgerDigest([...LEDGER, 'x.sql']) } }],
    ['different_contract', { identity: { ...IDENTITY, heldBefore: '20990102_000000_other.sql' } }],
    ['created_in_future', { manifest: { ...manifest, completedAt: new Date(NOW.getTime() + 6 * 60_000).toISOString() } }],
    ['stale', { manifest: { ...manifest, completedAt: minutesAgo(61) } }],
  ])('%s: %j', (reason, change) => {
    expect(isDumpValidForContract({ manifest, file, identity: IDENTITY, now: NOW, ...change })).toEqual({ valid: false, reason });
  });

  test('the freshness window defaults to 60 minutes and can be set; small clock skew is tolerated', () => {
    expect(PRE_CONTRACT_EVIDENCE_FRESHNESS_MS).toBe(3_600_000);
    const old = { ...manifest, createdAt: minutesAgo(300), completedAt: minutesAgo(59) };
    expect(isDumpValidForContract({ manifest: old, file, identity: IDENTITY, now: NOW }).valid).toBe(true);
    expect(isDumpValidForContract({ manifest: old, file, identity: IDENTITY, now: NOW, freshnessMs: 30 * 60_000 }).reason).toBe('stale');
    const skewed = { ...manifest, completedAt: new Date(NOW.getTime() + 4 * 60_000).toISOString() };
    expect(isDumpValidForContract({ manifest: skewed, file, identity: IDENTITY, now: NOW }).valid).toBe(true);
  });

  test('a manifest field out of contract is refused when building', () => {
    expect(() => buildDumpManifest(manifestFields({ heldBefore: '../escape.sql' }))).toThrow('pre_contract_manifest_invalid');
    expect(() => buildDumpManifest(manifestFields({ dumpId: 'pca-20261211T115500Z-0a1b2c3d' }))).toThrow('pre_contract_manifest_invalid');
    expect(parseDumpManifest(manifestFields({ pgDumpVersion: '18.4.1.2' }))).toBeNull();
  });
});

describe('administrator attestation', () => {
  const user = { userId: '7', username: 'admin' };
  const make = (overrides = {}) => newPreContractAttestation({ identity: IDENTITY, user, unavailableReason: 'pg_dump_missing',
    buildRevision: 'unknown', now: () => NOW, ...overrides });

  test('the typed confirmation is compared exactly', () => {
    expect(isAttestationConfirmation('I HAVE A BACKUP')).toBe(true);
    for (const value of ['i have a backup', 'I HAVE A BACKUP ', '', null]) expect(isAttestationConfirmation(value)).toBe(false);
  });

  test('bound to exactly one contract: the same pending file and ledger, within the freshness window', () => {
    const attestation = make();
    expect(attestation).toMatchObject({ heldBefore: HELD, ledgerDigest: DIGEST, attestedBy: user, statement: ATTESTATION_STATEMENT });
    expect(isAttestationValidForContract({ attestation, identity: IDENTITY, now: NOW })).toEqual({ valid: true, reason: null });
    expect(isAttestationValidForContract({ attestation, identity: { ...IDENTITY, heldBefore: '20990102_000000_next.sql' }, now: NOW }).reason)
      .toBe('different_contract');
    expect(isAttestationValidForContract({ attestation, identity: { ...IDENTITY, ledgerDigest: 'a'.repeat(64) }, now: NOW }).reason)
      .toBe('ledger_changed');
    expect(isAttestationValidForContract({ attestation, identity: IDENTITY, now: new Date(NOW.getTime() + 61 * 60_000) }).reason)
      .toBe('stale');
    expect(isAttestationValidForContract({ attestation: { ...attestation, statement: 'yes' }, identity: IDENTITY, now: NOW }).reason)
      .toBe('attestation_invalid');
  });

  test('saved in the work row and read back exactly; only a complete attestation row holds one', () => {
    const attestation = make();
    const resumeAfter = { ledgerDigest: DIGEST, ledgerCount: 2, ...attestationRowFields(attestation) };
    expect(Buffer.byteLength(writeResumeAfter(resumeAfter))).toBeLessThan(2048);
    const row = presentDumpWork({ work_key: HELD, domain: 'media', status: 'complete', reason_id: null, attempts: 0, revision: '4',
      resume_after: JSON.parse(writeResumeAfter(resumeAfter)), started_at: null, updated_at: NOW, completed_at: NOW });
    expect(attestationFromWorkRow(row)).toEqual(attestation);
    expect(attestationFromWorkRow({ ...row, status: 'failed' })).toBeNull();
    expect(attestationFromWorkRow({ ...row, evidence: 'dump' })).toBeNull();
    expect(attestationFromWorkRow(null)).toBeNull();
    // A row saved for another file cannot stand in for this one.
    expect(isAttestationValidForContract({ attestation: attestationFromWorkRow({ ...row, workKey: 'other.sql' }),
      identity: IDENTITY, now: NOW }).reason).toBe('different_contract');
  });

  test('a long user name is cut to the stored bound', () => {
    expect(make({ user: { userId: 9, username: 'x'.repeat(100) } }).attestedBy).toEqual({ userId: '9', username: 'x'.repeat(64) });
  });
});

describe('readPreContractEvidence', () => {
  function memoryStorage(files, { unsafe = false } = {}) {
    return {
      list: async () => {
        if (unsafe) throw new Error('storage_unavailable');
        return Object.keys(files).sort().map(name => {
          const [id, ...rest] = name.split('.');
          const suffix = rest.join('.');
          return { name, id, kind: suffix === 'dump' ? 'dump' : suffix === 'manifest.json' ? 'manifest' : 'dump_partial' };
        });
      },
      readJson: async name => files[name] ?? null,
      stat: async name => (files[name] === undefined ? null : { bytes: files[name] }),
    };
  }
  const entry = manifest => ({ [`${manifest.dumpId}.manifest.json`]: manifest, [`${manifest.dumpId}.dump`]: manifest.bytes });

  test('the newest valid evidence wins; stale and other-contract dumps are listed for retention', async () => {
    const valid = buildDumpManifest(manifestFields());
    const stale = buildDumpManifest(manifestFields({ dumpId: 'pcd-20261211T100000Z-00000001', createdAt: minutesAgo(120) }));
    const other = buildDumpManifest(manifestFields({ dumpId: 'pcd-20261101T000000Z-00000002', createdAt: '2026-11-01T00:00:00.000Z',
      heldBefore: '20980101_000000_older.sql', ledgerDigest: 'b'.repeat(64) }));
    const result = await readPreContractEvidence({ storage: memoryStorage({ ...entry(valid), ...entry(stale), ...entry(other) }),
      identity: IDENTITY, now: NOW });
    expect(result).toMatchObject({ status: 'valid', readable: true, evidence: { kind: 'dump', id: valid.dumpId } });
    expect(result.dumps.map(dump => dump.dumpId)).toEqual([other.dumpId, stale.dumpId, valid.dumpId]);
  });

  test('only stale evidence reports stale; nothing reports none; an unsafe directory has no dumps but keeps an attestation', async () => {
    const stale = buildDumpManifest(manifestFields({ createdAt: minutesAgo(120) }));
    expect((await readPreContractEvidence({ storage: memoryStorage(entry(stale)), identity: IDENTITY, now: NOW })).status).toBe('stale');
    expect((await readPreContractEvidence({ storage: memoryStorage({}), identity: IDENTITY, now: NOW })).status).toBe('none');
    const attestation = newPreContractAttestation({ identity: IDENTITY, user: { userId: '1', username: 'a' },
      unavailableReason: 'storage_unavailable', buildRevision: 'unknown', now: () => NOW });
    const unsafe = await readPreContractEvidence({ storage: memoryStorage({}, { unsafe: true }), identity: IDENTITY, attestation, now: NOW });
    expect(unsafe).toMatchObject({ status: 'valid', readable: false, evidence: { kind: 'attestation', id: attestation.attestationId }, dumps: [] });
  });

  test('a manifest whose dump is missing, truncated or named differently is not evidence', async () => {
    const manifest = buildDumpManifest(manifestFields());
    const cases = [
      { [`${manifest.dumpId}.manifest.json`]: manifest },
      { [`${manifest.dumpId}.manifest.json`]: manifest, [`${manifest.dumpId}.dump`]: 10 },
      { 'pcd-20261211T115501Z-ffffffff.manifest.json': manifest, 'pcd-20261211T115501Z-ffffffff.dump': manifest.bytes },
    ];
    for (const files of cases) {
      expect((await readPreContractEvidence({ storage: memoryStorage(files), identity: IDENTITY, now: NOW })).status).toBe('none');
    }
  });
});

describe('retention', () => {
  const dump = (id, createdAt, heldBefore, ledgerDigest = 'c'.repeat(64)) => ({ dumpId: id, createdAt, heldBefore, ledgerDigest, bytes: 100 });
  const older = dump('pcd-20261001T000000Z-00000001', '2026-10-01T00:00:00.000Z', '20980101_000000_first.sql');
  const newer = dump('pcd-20261101T000000Z-00000002', '2026-11-01T00:00:00.000Z', '20980201_000000_second.sql');
  const same = dump('pcd-20261211T110000Z-00000003', '2026-12-11T11:00:00.000Z', HELD, DIGEST);

  test('at most two are kept and the soak period is 14 days', () => {
    expect(MAX_KEPT_PRE_CONTRACT_DUMPS).toBe(2);
    expect(PRE_CONTRACT_DUMP_SOAK_DAYS).toBe(14);
  });

  test.each([
    ['no backups', [], new Set(), { admit: true, deleteBeforeStart: [], supersededAfterSuccess: [] }],
    ['one other backup', [older], new Set(), { admit: true, deleteBeforeStart: [] }],
    ['two others, oldest soaked', [newer, older], new Set([older.heldBefore]), { admit: true, deleteBeforeStart: [older] }],
    ['two others, oldest not soaked', [older, newer], new Set([newer.heldBefore]), { admit: false, reason: 'storage_full', oldest: older }],
    ['an older backup for the same update does not count and is replaced after success', [older, same], new Set(),
      { admit: true, deleteBeforeStart: [], supersededAfterSuccess: [same] }],
  ])('%s', (_label, dumps, soaked, expected) => {
    expect(planDumpRetention({ dumps, identity: IDENTITY, soaked })).toMatchObject(expected);
  });

  test('a backup for the update about to run is never removed before start or offered for deletion', () => {
    const plan = planDumpRetention({ dumps: [same, older, newer], identity: IDENTITY, soaked: new Set([older.heldBefore, newer.heldBefore]) });
    expect(plan.deleteBeforeStart).not.toContain(same);
    expect(oldestDeletableByAdministrator({ dumps: [same, newer, older], identity: IDENTITY })).toBe(older);
    expect(oldestDeletableByAdministrator({ dumps: [same], identity: IDENTITY })).toBeNull();
  });
});

describe('disk admission and the time bound', () => {
  test('needs the database size times 1.2 plus 1 GiB', () => {
    expect(requiredDumpBytes(0)).toBe(GIB);
    expect(requiredDumpBytes(10 * GIB)).toBe(13 * GIB);
    expect(assessDiskAdmission({ databaseBytes: 10 * GIB, availableBytes: 13 * GIB })).toEqual({ admitted: true, neededBytes: 13 * GIB, availableBytes: 13 * GIB });
    expect(assessDiskAdmission({ databaseBytes: 10 * GIB, availableBytes: 13 * GIB - 1 }).admitted).toBe(false);
    expect(assessDiskAdmission({ databaseBytes: 10 * GIB, availableBytes: 12 * GIB, reclaimableBytes: GIB }).admitted).toBe(true);
    expect(() => assessDiskAdmission({ databaseBytes: -1, availableBytes: 1 })).toThrow('database_size_invalid');
    expect(() => assessDiskAdmission({ databaseBytes: 1, availableBytes: Number.NaN })).toThrow('available_space_invalid');
  });

  test('max(10 min, size at 2 MiB/s), capped at 60 min', () => {
    expect(dumpTimeLimitMs(0)).toBe(600_000);
    expect(dumpTimeLimitMs(2 * 1024 * 1024 * 900)).toBe(900_000);
    expect(dumpTimeLimitMs(100 * GIB)).toBe(3_600_000);
  });
});

describe('reasons and the hold they produce', () => {
  test('every hold reason exists in the upgrade contract; retry budget is the first attempt plus three', () => {
    for (const reason of DUMP_HOLD_REASONS) expect(UPGRADE_HOLD_REASONS).toContain(reason);
    expect(MAX_DUMP_ATTEMPTS).toBe(4);
    expect(DUMP_RETRY_BACKOFF_MS).toHaveLength(3);
    expect(new PreContractDumpError('/etc/secret').reasonId).toBe('dump_failed');
    expect(DUMP_PRECONDITION_REASONS.every(reason => PRE_CONTRACT_DUMP_REASONS.includes(reason))).toBe(true);
  });

  const row = (status, reasonId = null) => ({ status, reasonId });
  test.each([
    ['valid', row('failed', 'pg_dump_missing'), null],
    ['none', null, 'dump_required'],
    ['stale', null, 'dump_stale'],
    ['none', row('running'), 'dump_required'],
    ['none', row('pending', 'dump_failed'), 'dump_required'],
    ['none', row('pending', 'verify_read_failed'), 'dump_unverified'],
    ['none', row('cancelled', 'cancelled_by_administrator'), 'dump_cancelled'],
    ['none', row('failed', 'storage_unavailable'), 'dump_unavailable'],
    ['none', row('failed', 'space_insufficient'), 'dump_space_insufficient'],
    ['none', row('failed', 'no_space_left'), 'dump_space_insufficient'],
    ['none', row('failed', 'storage_full'), 'dump_storage_full'],
    ['none', row('failed', 'dump_timeout'), 'dump_timeout'],
    ['none', row('failed', 'verify_table_count_mismatch'), 'dump_unverified'],
    ['none', row('failed', 'dump_failed'), 'dump_failed'],
    ['stale', row('complete'), 'dump_stale'],
  ])('evidence %s with %j holds with %s', (evidenceStatus, saved, expected) => {
    expect(dumpHoldReason({ evidenceStatus, row: saved })).toBe(expected);
  });
});

describe('the work row mirror', () => {
  test('unknown fields and malformed values are dropped; an unknown reason reads as dump_failed', () => {
    expect(readResumeAfter({ ledgerDigest: 'x', phase: 'drop', bytes: -1, dumpId: '../x', extra: 1, nextAttemptAt: 'soon' }))
      .toMatchObject({ ledgerDigest: null, phase: null, bytes: null, dumpId: null, nextAttemptAt: null });
    expect(presentDumpWork({ work_key: HELD, status: 'weird', reason_id: 'private', attempts: '2', revision: '3', resume_after: null }))
      .toMatchObject({ status: 'failed', reasonId: 'dump_failed', attempts: 2, revision: 3 });
    expect(writeResumeAfter({ a: 1, b: null, c: undefined })).toBe('{"a":1}');
  });
});

test('attestation statement and fields stay inside the manifest contract', () => {
  expect(() => buildAttestation({ attestationId: 'pcd-20261211T115500Z-0a1b2c3d', createdAt: NOW.toISOString(), heldBefore: HELD,
    ledgerDigest: DIGEST, ledgerCount: 2, buildRevision: 'unknown', attestedBy: { userId: '1', username: 'a' },
    unavailableReason: 'pg_dump_missing' })).toThrow('pre_contract_attestation_invalid');
});
