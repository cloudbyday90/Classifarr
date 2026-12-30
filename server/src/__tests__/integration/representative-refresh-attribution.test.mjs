/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, jest, test } from '@jest/globals';
import { createIntegrationDatabaseModuleMock } from './setup.mjs';
import { createInventoryDescriptionRefreshRepository } from '../../services/inventoryDescriptionRefreshRepository.mjs';
import { createInventoryRepresentativeProfileRepository, REPRESENTATIVE_PROFILE_LIBRARIES_SQL } from '../../services/inventoryRepresentativeProfileRepository.mjs';
import { createInventoryRepresentativeProfileRefresh } from '../../services/inventoryRepresentativeProfileRefresh.mjs';
import { registerInventoryRepresentativeProfileSchedule } from '../../services/inventoryRepresentativeProfileScheduler.mjs';
import { readRepresentativeRefreshTaskFailure } from '../../services/inventoryRepresentativeRefreshFailure.mjs';
import { representativeProfileFixture } from '../helpers/inventoryRepresentativeProfileFixture.mjs';

const database = createIntegrationDatabaseModuleMock();

test.each([
  ['snapshot_read', 'SELECT pg_sleep(30)', 'database_query_cancelled', '57014'],
  ['state_read', 'SELECT pg_cancel_backend(pg_backend_pid()), pg_sleep(30)', 'database_query_cancelled', '57014'],
  ...['snapshot_read', 'state_read'].map(stage => [stage,
    `DO $storage$ BEGIN RAISE EXCEPTION USING ERRCODE='53100', MESSAGE='PRIVATE disk failure'; END; $storage$`,
    'database_disk_full', '53100']),
])('real PostgreSQL fault at %s (%s) survives worker and scheduler boundaries', async (stage, faultSql, category, sqlState) => {
  const { state, identity } = representativeProfileFixture();
  const faulty = { withTransaction: callback => database.withTransaction(client => callback({
    // Keep actual configured SET LOCAL limits. Only a disposable SELECT is replaced.
    query: (sql, params) => {
      const fault = stage === 'state_read' ? sql.trimStart().startsWith('SELECT rag_enabled') : sql === REPRESENTATIVE_PROFILE_LIBRARIES_SQL;
      return client.query(fault ? faultSql : sql, fault ? [] : params);
    },
  })) };
  const worker = createInventoryRepresentativeProfileRefresh({ now: () => 0,
    readState: stage === 'state_read' ? createInventoryDescriptionRefreshRepository(faulty).readState : async () => state,
    repository: createInventoryRepresentativeProfileRepository(faulty),
    createEmbedder: () => ({ ...identity, inspect: async () => identity }), fit: jest.fn(),
  });
  const scheduler = { schedule: jest.fn(), scheduleInitial: jest.fn() };
  registerInventoryRepresentativeProfileSchedule(scheduler, { worker, log: { info: jest.fn() } });
  try {
    const error = await scheduler.schedule.mock.calls[0][2]().catch(reason => reason);
    expect(error.message).toBe('inventory_representative_refresh_unavailable');
    const data = readRepresentativeRefreshTaskFailure(error);
    expect(data.failure).toMatchObject({ stage, category, sqlState, incidentId: expect.any(String),
      operationDurationMs: expect.any(Number), databaseDurationMs: expect.any(Number) });
    expect(data.failure).toEqual(worker.getStatus().failure);
    if (sqlState === '53100') expect(data).toMatchObject({ retryAfterSeconds: 3600,
      problem: expect.stringContaining('reported insufficient storage'), steps: expect.stringContaining('Preserve backups') });
    expect(JSON.stringify(data)).not.toMatch(/pg_sleep|pg_cancel_backend|statement timeout|parameters|PRIVATE|password/);
    expect(worker.getStatus().cacheStored).toBe(false);
    expect((await database.query('SELECT 1 AS healthy')).rows[0].healthy).toBe(1);
  } finally { worker.stop(); }
});
