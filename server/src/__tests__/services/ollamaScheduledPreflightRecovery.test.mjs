/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeEach, expect, jest, test } from '@jest/globals';
import { createLoggerModuleMock, createMockDb, createNamedMockModule } from '../helpers/mockFactory.mjs';

const db = createMockDb();
const { logger, module: loggerModule } = createLoggerModuleMock();
jest.unstable_mockModule('../../config/database.mjs', () => createNamedMockModule('pool', db));
jest.unstable_mockModule('../../utils/logger.mjs', () => loggerModule);
const { runScheduledPreflight } = await import('../../services/ollamaScheduledPreflight.mjs');

const provider = { primary_provider: 'ollama', ollama_fallback_enabled: false, embedding_provider_mode: 'same' };
function setup({ config = { host: 'configured.example', port: '11434', model: 'fixture-model' }, result, row = provider } = {}) {
  db.query.mockResolvedValue({ rows: [row] });
  const recovery = { recovered: jest.fn(async () => {}), failed: jest.fn() };
  const run = (failureCount = 0) => runScheduledPreflight({ enabled: true, baseIntervalMs: 60_000, failureCount }, {
    getConfig: async () => config, preflightConnection: jest.fn(async () => result),
    scheduleNext: delayMs => ({ delayMs, nextScheduledAt: 'later' }), recovery,
  });
  return { recovery, run };
}
// The check normalizes what is configured, so both sides must use what it reports.
const passed = { success: true, host: 'ollama.example', port: 11434, models: [], latency_ms: 1 };
const failed = { success: false, host: 'ollama.example', port: 11434, error: 'refused', errorCode: 'ECONNREFUSED', failureType: 'connectivity' };
beforeEach(() => { jest.clearAllMocks(); });

test('a passed check looks for the warnings of the same host, port and model', async () => {
  const { recovery, run } = setup({ result: passed });
  await expect(run(2)).resolves.toMatchObject({ failureCount: 0, lastScheduledPreflight: { success: true } });
  expect(recovery.recovered.mock.calls).toEqual([['ollama:ollama.example:11434:fixture-model', [{
    level: 'WARN', module: 'OllamaService', message: 'Scheduled Ollama preflight failed',
    metadataFilter: { host: 'ollama.example', port: 11434, model: 'fixture-model' }, elapsedMs: 0, hold: 'when_frequent',
    kind: 'ollama_check_passed', proof: 'scheduled_check_passed',
    note: expect.stringMatching(/^Closed automatically\. A later scheduled check reached the same Ollama host and model/),
  }]]]);
  expect(recovery.failed).not.toHaveBeenCalled();
});

test.each(['fixture-model', undefined])('a failed check resets the same key, and its warning carries the filtered values (model=%s)', async model => {
  const config = { host: 'configured.example', port: 11434, model };
  const bad = setup({ config, result: failed });
  await expect(bad.run(1)).resolves.toMatchObject({ failureCount: 2 });
  expect(bad.recovery.recovered).not.toHaveBeenCalled();
  const [message, metadata] = logger.warn.mock.calls[0];
  const good = setup({ config, result: passed });
  await good.run();
  const [key, [request]] = good.recovery.recovered.mock.calls[0];
  expect(bad.recovery.failed.mock.calls).toEqual([[key]]);
  expect(message).toBe(request.message);
  expect(Object.keys(request.metadataFilter)).toEqual(['host', 'port', 'model']);
  for (const [field, value] of Object.entries(request.metadataFilter)) {
    expect(Object.hasOwn(metadata, field)).toBe(true); expect(metadata[field]).toBe(value);
  }
});

test.each([
  ['Ollama is not used', { row: { ...provider, primary_provider: 'none' }, result: passed }],
  ['no host is configured', { config: { host: null }, result: passed }],
])('a skipped check proves nothing: %s', async (_label, options) => {
  const { recovery, run } = setup(options);
  await expect(run()).resolves.toMatchObject({ lastScheduledPreflight: { skipped: true } });
  expect(recovery.recovered).not.toHaveBeenCalled(); expect(recovery.failed).not.toHaveBeenCalled();
});

test('the check does not wait for closing', async () => {
  const { recovery, run } = setup({ result: passed });
  recovery.recovered.mockReturnValue(new Promise(() => {}));
  await expect(run()).resolves.toMatchObject({ lastScheduledPreflight: { success: true } });
});
