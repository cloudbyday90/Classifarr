/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { EventEmitter } from 'node:events';
import { jest } from '@jest/globals';
import { startApplication } from '../bootstrap/startApplication.mjs';
import { readOperatingMode, getBackupRuntimeStatus } from '../config/operatingMode.mjs';

function setup(mode) {
  const admission = { assertHealthy: jest.fn(), release: jest.fn() };
  const normal = { registerServerProcessHandlers: jest.fn(), startServer: jest.fn().mockResolvedValue('normal') };
  const restore = { startRestoreServer: jest.fn().mockResolvedValue('restore') };
  const options = {
    database: {}, environment: mode === undefined ? {} : { CLASSIFARR_RUNTIME_MODE: mode },
    processRef: new EventEmitter(), acquireAdmission: jest.fn().mockResolvedValue(admission),
    onAdmissionLost: jest.fn(), loadNormal: jest.fn().mockResolvedValue(normal), loadRestore: jest.fn().mockResolvedValue(restore),
    runInProcessMigrations: jest.fn().mockResolvedValue({ status: 'complete', applied: 0, total: 1 }),
  };
  return { options, admission, normal, restore, start: () => startApplication(options) };
}

test('normal default admits before importing normal services and retains lock through shutdown', async () => {
  const { start, options, admission, normal } = setup();
  await expect(start()).resolves.toBe('normal');
  expect(options.acquireAdmission).toHaveBeenCalledWith({ database: options.database, onLost: options.onAdmissionLost });
  expect(options.acquireAdmission.mock.invocationCallOrder[0]).toBeLessThan(options.loadNormal.mock.invocationCallOrder[0]);
  expect(admission.assertHealthy).toHaveBeenCalledTimes(3);
  expect(options.runInProcessMigrations.mock.invocationCallOrder[0]).toBeLessThan(options.loadNormal.mock.invocationCallOrder[0]);
  expect(normal.registerServerProcessHandlers).toHaveBeenCalledTimes(1);
  expect(options.loadRestore).not.toHaveBeenCalled();
  expect(admission.release).not.toHaveBeenCalled();
  options.processRef.emit('exit');
  expect(admission.release).toHaveBeenCalledTimes(1);
});

test('restore branch never acquires normal admission or imports normal runtime', async () => {
  const { start, options, restore } = setup('restore');
  await expect(start()).resolves.toBe('restore');
  expect(restore.startRestoreServer).toHaveBeenCalledWith({ database: options.database });
  expect(options.acquireAdmission).not.toHaveBeenCalled();
  expect(options.loadNormal).not.toHaveBeenCalled();
});

test.each(['', 'NORMAL', ' restore ', 'other'])('invalid mode %s loads neither runtime', async mode => {
  const { start, options } = setup(mode);
  await expect(start()).rejects.toThrow('must be normal or restore');
  expect(options.acquireAdmission).not.toHaveBeenCalled();
  expect(options.loadNormal).not.toHaveBeenCalled();
  expect(options.loadRestore).not.toHaveBeenCalled();
});

test('refused admission prevents all normal imports', async () => {
  const { start, options } = setup();
  options.acquireAdmission.mockRejectedValue(new Error('blocked'));
  await expect(start()).rejects.toThrow('blocked');
  expect(options.loadNormal).not.toHaveBeenCalled();
});

test('normal startup cannot omit the fail-stop callback', async () => {
  const { start, options } = setup();
  options.onAdmissionLost = undefined;
  await expect(start()).rejects.toThrow('requires a fail-stop handler');
  expect(options.acquireAdmission).not.toHaveBeenCalled();
  expect(options.loadNormal).not.toHaveBeenCalled();
});

test('loss while importing prevents initialization and does not release before process exits', async () => {
  const { start, options, admission, normal } = setup();
  admission.assertHealthy.mockImplementationOnce(() => {}).mockImplementationOnce(() => {})
    .mockImplementationOnce(() => { throw new Error('lost'); });
  await expect(start()).rejects.toThrow('lost');
  expect(normal.startServer).not.toHaveBeenCalled();
  expect(admission.release).not.toHaveBeenCalled();
  options.processRef.emit('exit');
  expect(admission.release).toHaveBeenCalledTimes(1);
});

test('runtime status and mode are explicit and fail closed', () => {
  const original = process.env.CLASSIFARR_RUNTIME_MODE;
  try {
    delete process.env.CLASSIFARR_RUNTIME_MODE;
    expect(readOperatingMode()).toBe('normal');
    expect(getBackupRuntimeStatus()).toEqual({ mode: 'normal', restoreAllowed: false, restartRequired: false });
    process.env.CLASSIFARR_RUNTIME_MODE = 'restore';
    expect(getBackupRuntimeStatus()).toEqual({ mode: 'restore', restoreAllowed: true, restartRequired: true });
    process.env.CLASSIFARR_RUNTIME_MODE = 'invalid';
    expect(getBackupRuntimeStatus).toThrow();
  } finally {
    if (original === undefined) delete process.env.CLASSIFARR_RUNTIME_MODE;
    else process.env.CLASSIFARR_RUNTIME_MODE = original;
  }
});

test('external schema readiness runs before normal service imports without seeding the gate', async () => {
  const s = setup();
  s.options.environment.CLASSIFARR_SCHEMA_MAINTENANCE = 'external';
  s.options.verifySchema = jest.fn().mockResolvedValue({ status: 'ready' });
  await expect(s.start()).resolves.toBe('normal');
  expect(s.options.verifySchema.mock.invocationCallOrder[0]).toBeLessThan(s.options.loadNormal.mock.invocationCallOrder[0]);
  expect(await s.options.acquireAdmission.mock.calls[0][0].seedMissingGate()).toBe(false);
});

test('external readiness failure loads no workers and retains admission until process exit', async () => {
  const s = setup();
  s.options.environment.CLASSIFARR_SCHEMA_MAINTENANCE = 'external';
  s.options.verifySchema = jest.fn().mockRejectedValue(new Error('schema_maintenance_required'));
  await expect(s.start()).rejects.toThrow('schema_maintenance_required');
  expect(s.options.loadNormal).not.toHaveBeenCalled();
  expect(s.admission.release).not.toHaveBeenCalled();
  s.options.processRef.emit('exit');
  expect(s.admission.release).toHaveBeenCalledTimes(1);
});

test('external mode cannot load the privileged restore runtime', async () => {
  const s = setup('restore');
  s.options.environment.CLASSIFARR_SCHEMA_MAINTENANCE = 'external';
  await expect(s.start()).rejects.toThrow('separate maintenance process');
  expect(s.options.loadRestore).not.toHaveBeenCalled();
});

test('supervised readiness runs under admission before imports, without gate seeding or authority claims', async () => {
  const s = setup();
  s.options.environment.CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF = 'supervised-v1';
  s.options.verifySupervisedSchema = jest.fn().mockResolvedValue({ status: 'ready' });
  s.options.verifySchema = jest.fn();
  await expect(s.start()).resolves.toBe('normal');
  expect(s.options.verifySupervisedSchema).toHaveBeenCalledWith({ database: s.options.database });
  expect(s.options.acquireAdmission.mock.invocationCallOrder[0]).toBeLessThan(s.options.verifySupervisedSchema.mock.invocationCallOrder[0]);
  expect(s.options.verifySupervisedSchema.mock.invocationCallOrder[0]).toBeLessThan(s.options.loadNormal.mock.invocationCallOrder[0]);
  expect(await s.options.acquireAdmission.mock.calls[0][0].seedMissingGate()).toBe(false);
  expect(s.options.verifySchema).not.toHaveBeenCalled();
});
test('failed supervised readiness starts no services and holds admission until exit', async () => {
  const s = setup();
  s.options.environment.CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF = 'supervised-v1';
  s.options.verifySupervisedSchema = jest.fn().mockRejectedValue(new Error('schema_maintenance_required'));
  await expect(s.start()).rejects.toThrow('schema_maintenance_required');
  expect(s.options.loadNormal).not.toHaveBeenCalled();
  expect(s.admission.release).not.toHaveBeenCalled();
  s.options.processRef.emit('exit');
  expect(s.admission.release).toHaveBeenCalledTimes(1);
});
test.each([{ CLASSIFARR_SCHEMA_MAINTENANCE: 'external' }, { CLASSIFARR_RUNTIME_MODE: 'restore' }])('rejects supervised hint with %j before any imports', async mode => {
  const s = setup();
  s.options.environment = { ...mode, CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF: 'supervised-v1' };
  await expect(s.start()).rejects.toThrow('handoff_invalid');
  expect(s.options.acquireAdmission).not.toHaveBeenCalled();
  expect(s.options.loadNormal).not.toHaveBeenCalled();
  expect(s.options.loadRestore).not.toHaveBeenCalled();
});
