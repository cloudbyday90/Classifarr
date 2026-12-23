/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest, test, expect, beforeEach, afterEach } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { runScheduledInstallationProbe } from '../../scripts/scheduledInstallationProbe.mjs';
import { waitForScheduledCompletion, waitForScheduledProgress } from '../../scripts/scheduledInstallationEvidence.mjs';
import { installationFailureEvidence } from '../../scripts/installationFailureEvidence.mjs';
import { createScheduledInstallationFixture, seedScheduledInstallation } from '../../scripts/scheduledInstallationFixture.mjs';

const guard = { CLASSIFARR_UPGRADE_DRILL: 'isolated-compose-v1', POSTGRES_HOST: 'localhost', POSTGRES_PORT: '5432',
  POSTGRES_DB: 'classifarr', POSTGRES_USER: 'classifarr', BACKUP_DIR: '/app/data/backups', MIGRATIONS_DIR: '/app/database/migrations' };
let previous;
beforeEach(() => { previous = Object.fromEntries(Object.keys(guard).map(key => [key, process.env[key]])); Object.assign(process.env, guard); });
afterEach(() => { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });

test('wait observes progress without initiating work', async () => {
  const check = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const sleep = jest.fn();
  await waitForScheduledProgress(check, 'ingestion_started', { sleep, now: () => 0 });
  expect(check).toHaveBeenCalledTimes(2);
  expect(sleep).toHaveBeenCalledWith(500);
});
test('stalled progress has a finite deadline and a fixed failure classification', async () => {
  let time = 0;
  await expect(waitForScheduledProgress(async () => false, 'metadata_and_profiles',
    { timeout: 1000, now: () => time, sleep: async ms => { time += ms; } }))
    .rejects.toThrow('scheduled_installation_timeout:metadata_and_profiles');
  expect(time).toBe(1000);
});
test.each([0, -1, Infinity, 420001, 1.5])('rejects invalid wait bound %s', async timeout => {
  await expect(waitForScheduledProgress(jest.fn(), 'refill_lock', { timeout })).rejects.toThrow('invalid_scheduler_wait');
});
function completionDatabase({ phase = 'complete', handedOff = true, tasks = 4, status = 'completed', refreshed = '1' } = {}) {
  return { query: jest.fn(async sql => {
    if (sql.includes('FROM task_queue')) return { rows: Array.from({ length: tasks }, () => ({ task_type: 'metadata_enrichment', status })) };
    if (sql.includes('FROM library_ingestion_state')) return { rows: [1, 2].map(() => ({ phase, handed_off: handedOff })) };
    return { rows: [1, 2, 3].map(library_id => ({ library_id, name: 'x', is_active: true, has_inventory: true, has_profile: true,
      source_revision: '1', acknowledged_revision: refreshed, profile_revision: refreshed, read_at: new Date(0) })) };
  }) };
}
const shortWait = () => { let time = 0; return { timeout: 1000, now: () => time, sleep: async ms => { time += ms; } }; };
test('completion requires both hand-offs, all four tasks and both current profiles', async () => {
  await expect(waitForScheduledCompletion(completionDatabase(), [1, 2], shortWait())).resolves.toBeUndefined();
});
test.each([
  [{ phase: 'retry_wait', handedOff: false, tasks: 0, refreshed: '0' },
    { ingestionComplete: 0, ingestionRetryWait: 2, handoffs: 0, tasks: 0, completedTasks: 0, currentProfiles: 0 }],
  [{ phase: 'running', handedOff: false }, { ingestionComplete: 0, ingestionRunning: 2, handoffs: 0 }],
  [{ status: 'pending' }, { ingestionComplete: 2, handoffs: 2, tasks: 4, completedTasks: 0, currentProfiles: 2 }],
  [{ tasks: 5 }, { tasks: 5, completedTasks: 5 }],
  [{ refreshed: '0' }, { completedTasks: 4, currentProfiles: 0 }],
])('a stalled completion reports its last observed counts %#', async (state, expected) => {
  const failure = await waitForScheduledCompletion(completionDatabase(state), [1, 2], shortWait()).catch(error => error);
  expect(failure.message).toBe('scheduled_installation_timeout:metadata_and_profiles');
  expect(failure.progress).toMatchObject(expected);
  expect(installationFailureEvidence(failure)).toMatchObject({ category: 'timeout', stage: 'metadata_and_profiles', progress: expected });
});
test('a database failure while waiting is not reported as a stall', async () => {
  const failure = await waitForScheduledCompletion({ query: async () => { throw Object.assign(new Error('private'), { code: '57014' }); } },
    [1, 2], shortWait()).catch(error => error);
  expect(failure.progress).toBeUndefined();
  expect(installationFailureEvidence(failure)).toMatchObject({ category: 'database', code: '57014', stage: null });
});
test('fixture and probe refuse non-drill environments before DB access', async () => {
  delete process.env.CLASSIFARR_UPGRADE_DRILL;
  const query = jest.fn();
  await expect(runScheduledInstallationProbe({ query })).rejects.toThrow();
  await expect(seedScheduledInstallation({ query }, 'http://127.0.0.1:1')).rejects.toThrow();
  await expect(createScheduledInstallationFixture()).rejects.toThrow();
  expect(query).not.toHaveBeenCalled();
});
test('seeding rejects external source origins', async () => {
  await expect(seedScheduledInstallation({}, 'https://example.com')).rejects.toThrow('scheduler_fixture_origin_invalid');
});
test('synthetic wire server releases a held request and includes unsupported audio', async () => {
  const fixture = await createScheduledInstallationFixture();
  try {
    const result = fetch(`${fixture.origin}/Items?ParentId=scheduler-movie&StartIndex=0&Limit=100`);
    await waitForScheduledProgress(() => fixture.reached, 'ingestion_started', { timeout: 5000 });
    expect(fixture.requests.movie).toBe(0);
    fixture.release();
    const body = await (await result).json();
    expect(body.Items.map(item => item.Type)).toEqual(['Movie', 'Movie', 'Audio']);
    expect(fixture.requests).toEqual({ movie: 1, tv: 0, audio: 1 });
    expect((await fetch(`${fixture.origin}/unrecognized`)).status).toBe(400);
    const tv = await (await fetch(`${fixture.origin}/Items?ParentId=scheduler-tv&Limit=1&StartIndex=1`)).json();
    expect(tv.Items.map(item => item.Type)).toEqual(['Series']);
  } finally { await fixture.close(); }
});
test('observer does not invoke scheduler or writer service entrypoints', () => {
  const source = readFileSync(new URL('../../scripts/scheduledInstallationProbe.mjs', import.meta.url), 'utf8');
  expect(source).not.toMatch(/\.syncLibrary\(|\.refillQueue\(|\.processMetadataEnrichmentTask\(|\.schedule\(|\.startWorker\(/);
  expect(source).not.toContain('UPDATE library_ingestion_state');
  expect(source).not.toContain('INSERT INTO task_queue');
});

test('backlog fixture paginates 300 items per type and keeps music separate', async () => {
  const fixture = await createScheduledInstallationFixture({ profile: 'backlog' });
  try {
    fixture.release();
    for (const type of ['movie', 'tv']) {
      const first = await (await fetch(`${fixture.origin}/Items?ParentId=restart-${type}&StartIndex=0&Limit=250`)).json();
      const second = await (await fetch(`${fixture.origin}/Items?ParentId=restart-${type}&StartIndex=250&Limit=250`)).json();
      expect(first.TotalRecordCount).toBe(301);
      expect(first.Items).toHaveLength(250);
      expect(second.Items).toHaveLength(51);
      expect(second.Items.at(-1).Type).toBe('Audio');
      expect(new Set([...first.Items, ...second.Items].map(row => row.Id)).size).toBe(301);
    }
    expect((await fetch(`${fixture.origin}/Items?ParentId=scheduler-movie`)).status).toBe(400);
  } finally { await fixture.close(); }
  await expect(createScheduledInstallationFixture({ profile: 'unbounded' })).rejects.toThrow('invalid_scheduler_fixture_profile');
});

test('small and backlog seed identities do not collide on library name/type uniqueness', async () => {
  const calls = [];
  const client = { query: jest.fn(async (sql, values) => {
    calls.push({ sql, values });
    return { rows: [{ id: 1 }] };
  }) };
  const db = { withTransaction: callback => callback(client) };
  for (const profile of ['small', 'backlog']) await seedScheduledInstallation(db, 'http://127.0.0.1:1234', { profile });
  const inserts = calls.filter(row => row.sql.includes('INSERT INTO libraries'));
  expect(new Set(inserts.flatMap(row => row.values.slice(1))).size).toBe(8);
});
