/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { EventEmitter } from 'node:events';
import { jest } from '@jest/globals';
import { startApplication } from '../bootstrap/startApplication.mjs';

const held = Object.freeze({ status: 'held', heldBefore: '20990101_000000_program.sql', reasons: ['postgres_version_unsupported'], applied: 1, total: 2 });
const heldError = () => Object.assign(new Error('postgres_version_unsupported'), { outcome: { status: 'held', heldBefore: null,
  reasons: ['postgres_version_unsupported'], postgres: { versionNum: 170004 } } });

function setup(environment = {}) {
  const admission = { assertHealthy: jest.fn(), release: jest.fn() };
  const upgradeAdmission = { assertHealthy: jest.fn(), release: jest.fn() };
  const normal = { registerServerProcessHandlers: jest.fn(), startServer: jest.fn().mockResolvedValue('normal') };
  const upgrade = { startUpgradeServer: jest.fn().mockResolvedValue('upgrade') };
  const restore = { startRestoreServer: jest.fn().mockResolvedValue('restore') };
  const options = {
    database: {}, environment, processRef: new EventEmitter(), onAdmissionLost: jest.fn(),
    acquireAdmission: jest.fn().mockResolvedValue(admission), acquireUpgradeAdmission: jest.fn().mockResolvedValue(upgradeAdmission),
    verifySchema: jest.fn().mockResolvedValue({ status: 'ready' }), verifySupervisedSchema: jest.fn().mockResolvedValue({ status: 'ready' }),
    runInProcessMigrations: jest.fn().mockResolvedValue({ status: 'complete', applied: 0, total: 2 }),
    loadNormal: jest.fn().mockResolvedValue(normal), loadRestore: jest.fn().mockResolvedValue(restore),
    loadUpgrade: jest.fn().mockResolvedValue(upgrade),
  };
  return { options, admission, upgradeAdmission, normal, upgrade, restore, start: () => startApplication(options) };
}

test.each([['supervised-held-v1', 'supervisor'], ['supervised-held-final-v1', 'restart']])('held hint %s starts upgrade maintenance without readiness or shared admission', async (hint, rerun) => {
  const s = setup({ CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF: hint });
  await expect(s.start()).resolves.toBe('upgrade');
  expect(s.options.acquireUpgradeAdmission).toHaveBeenCalledWith({ database: s.options.database, onLost: s.options.onAdmissionLost });
  expect(s.options.acquireUpgradeAdmission.mock.invocationCallOrder[0]).toBeLessThan(s.options.loadUpgrade.mock.invocationCallOrder[0]);
  expect(s.upgrade.startUpgradeServer).toHaveBeenCalledWith({ database: s.options.database, held: null, rerun, schemaEnvironment: {} });
  for (const fn of ['acquireAdmission', 'verifySchema', 'verifySupervisedSchema', 'runInProcessMigrations', 'loadNormal', 'loadRestore']) {
    expect(s.options[fn]).not.toHaveBeenCalled();
  }
  expect(s.upgradeAdmission.assertHealthy).toHaveBeenCalledTimes(2);
  expect(s.upgradeAdmission.release).not.toHaveBeenCalled();
  s.options.processRef.emit('exit');
  expect(s.upgradeAdmission.release).toHaveBeenCalledTimes(1);
});

test('a held in-process update yields shared admission, then holds the maintenance lock exclusively', async () => {
  const s = setup();
  s.options.runInProcessMigrations.mockResolvedValue(held);
  await expect(s.start()).resolves.toBe('upgrade');
  expect(s.options.acquireAdmission.mock.invocationCallOrder[0]).toBeLessThan(s.options.runInProcessMigrations.mock.invocationCallOrder[0]);
  expect(s.admission.release).toHaveBeenCalledTimes(1);
  expect(s.admission.release.mock.invocationCallOrder[0]).toBeLessThan(s.options.acquireUpgradeAdmission.mock.invocationCallOrder[0]);
  expect(s.options.loadNormal).not.toHaveBeenCalled();
  expect(s.upgrade.startUpgradeServer).toHaveBeenCalledWith({ database: s.options.database,
    held: expect.objectContaining({ status: 'held', heldBefore: held.heldBefore, reasons: held.reasons }), rerun: 'restart', schemaEnvironment: {} });
  // Only the upgrade admission remains bound to process exit.
  s.options.processRef.emit('exit');
  expect(s.admission.release).toHaveBeenCalledTimes(1);
  expect(s.upgradeAdmission.release).toHaveBeenCalledTimes(1);
});

test('a completed in-process update starts the normal runtime after the schema step', async () => {
  const s = setup();
  await expect(s.start()).resolves.toBe('normal');
  expect(s.options.runInProcessMigrations.mock.invocationCallOrder[0]).toBeLessThan(s.options.loadNormal.mock.invocationCallOrder[0]);
  expect(s.options.acquireUpgradeAdmission).not.toHaveBeenCalled();
});

test('a failing in-process update keeps the refusal and the admission until exit', async () => {
  const s = setup();
  s.options.runInProcessMigrations.mockRejectedValue(new Error('Migration failed: x.sql'));
  await expect(s.start()).rejects.toThrow('Migration failed');
  expect(s.options.acquireUpgradeAdmission).not.toHaveBeenCalled();
  expect(s.admission.release).not.toHaveBeenCalled();
});

test('external schema distinguishes a held update from maintenance not run', async () => {
  const environment = { CLASSIFARR_SCHEMA_MAINTENANCE: 'external', MIGRATIONS_DIR: '/fixed' };
  const heldStart = setup(environment);
  heldStart.options.verifySchema.mockRejectedValue(heldError());
  await expect(heldStart.start()).resolves.toBe('upgrade');
  expect(heldStart.admission.release).toHaveBeenCalledTimes(1);
  expect(heldStart.options.runInProcessMigrations).not.toHaveBeenCalled();
  expect(heldStart.upgrade.startUpgradeServer).toHaveBeenCalledWith(expect.objectContaining({ rerun: 'restart', schemaEnvironment: environment }));

  const notRun = setup(environment);
  notRun.options.verifySchema.mockRejectedValue(new Error('schema_maintenance_required'));
  await expect(notRun.start()).rejects.toThrow('schema_maintenance_required');
  expect(notRun.options.acquireUpgradeAdmission).not.toHaveBeenCalled();
  expect(notRun.admission.release).not.toHaveBeenCalled();
});

test('an error that only looks held keeps the external refusal', async () => {
  const s = setup({ CLASSIFARR_SCHEMA_MAINTENANCE: 'external' });
  s.options.verifySchema.mockRejectedValue(Object.assign(new Error('postgres_version_unsupported'),
    { outcome: { status: 'held', heldBefore: null, reasons: ['private detail'] } }));
  await expect(s.start()).rejects.toThrow('postgres_version_unsupported');
  expect(s.options.acquireUpgradeAdmission).not.toHaveBeenCalled();
});

test('supervised readiness never enters upgrade maintenance by itself', async () => {
  const s = setup({ CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF: 'supervised-v1' });
  s.options.verifySupervisedSchema.mockRejectedValue(heldError());
  await expect(s.start()).rejects.toThrow('postgres_version_unsupported');
  expect(s.options.acquireUpgradeAdmission).not.toHaveBeenCalled();
  expect(s.options.runInProcessMigrations).not.toHaveBeenCalled();
});

test('a hand-set upgrade mode is rejected before any admission or import', async () => {
  const s = setup({ CLASSIFARR_RUNTIME_MODE: 'upgrade' });
  await expect(s.start()).rejects.toThrow('upgrade maintenance starts automatically and cannot be selected');
  for (const fn of ['acquireAdmission', 'acquireUpgradeAdmission', 'runInProcessMigrations', 'loadNormal', 'loadRestore', 'loadUpgrade']) {
    expect(s.options[fn]).not.toHaveBeenCalled();
  }
});

test('restore mode takes precedence: no schema step or upgrade detection runs', async () => {
  const s = setup({ CLASSIFARR_RUNTIME_MODE: 'restore' });
  s.options.runInProcessMigrations.mockResolvedValue(held);
  await expect(s.start()).resolves.toBe('restore');
  expect(s.options.runInProcessMigrations).not.toHaveBeenCalled();
  expect(s.options.acquireUpgradeAdmission).not.toHaveBeenCalled();
});

test('a held hint cannot be combined with restore mode', async () => {
  const s = setup({ CLASSIFARR_RUNTIME_MODE: 'restore', CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF: 'supervised-held-v1' });
  await expect(s.start()).rejects.toThrow('handoff_invalid');
  expect(s.options.loadRestore).not.toHaveBeenCalled();
  expect(s.options.loadUpgrade).not.toHaveBeenCalled();
});

test('upgrade maintenance requires the fail-stop handler', async () => {
  const s = setup({ CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF: 'supervised-held-v1' });
  s.options.onAdmissionLost = undefined;
  await expect(s.start()).rejects.toThrow('fail-stop handler');
  expect(s.options.acquireUpgradeAdmission).not.toHaveBeenCalled();
});

test('refused exclusive admission loads no upgrade runtime', async () => {
  const s = setup({ CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF: 'supervised-held-v1' });
  s.options.acquireUpgradeAdmission.mockRejectedValue(new Error('upgrade_maintenance_admission_unavailable'));
  await expect(s.start()).rejects.toThrow('admission_unavailable');
  expect(s.options.loadUpgrade).not.toHaveBeenCalled();
});

test('admission lost while loading the upgrade runtime starts no server', async () => {
  const s = setup({ CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF: 'supervised-held-v1' });
  s.upgradeAdmission.assertHealthy.mockImplementationOnce(() => {}).mockImplementationOnce(() => { throw new Error('lost'); });
  await expect(s.start()).rejects.toThrow('lost');
  expect(s.upgrade.startUpgradeServer).not.toHaveBeenCalled();
});
