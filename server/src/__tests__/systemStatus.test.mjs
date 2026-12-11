/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

import { jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';
import { createNamedMockModule, createPassThroughAuthMock} from './helpers/mockFactory.mjs';
import { errorHandler } from '../middleware/errorHandler.mjs';
import { createPgvectorSelectionReport, PGVECTOR_REPORT_KEY } from '../services/pgvectorSelectionReport.mjs';

const mockDb = { query: jest.fn() };

jest.unstable_mockModule('../config/database.mjs', () => createNamedMockModule('pool', mockDb));

jest.unstable_mockModule('../middleware/auth.mjs', () => createPassThroughAuthMock());

const db = mockDb;
const healthCheckService = {
  getUptime: jest.fn(() => 12345),
  checkDatabase: jest.fn(),
  checkProcessMemory: jest.fn(),
  getAllServicesHealth: jest.fn(),
  getHealthCache: jest.fn(),
  getHealthFreshnessPolicy: jest.fn(),
  runAllHealthChecks: jest.fn(),
  checkQueueWorker: jest.fn(),
  isHeartbeatRunning: jest.fn(),
  startHeartbeat: jest.fn(),
  stopHeartbeat: jest.fn(),
};
jest.unstable_mockModule('../services/healthCheckService.mjs', () => ({
  healthCheckService: {},
  ...healthCheckService
}));
const { router: systemRoutes } = await import('../routes/system.mjs');

describe('System Status Endpoint', () => {
  let app;

  beforeEach(() => {
    app = express();
    app.use(express.json());
    app.use('/api/system', systemRoutes);
    app.use(errorHandler);

    jest.clearAllMocks();
  });

  test('returns pgvector details from settings', async () => {
    db.query
      .mockResolvedValueOnce({
        rows: [
          { key: 'avx_guard_pgvector_selected', value: 'avx2' },
          { key: 'avx_guard_pgvector_build', value: 'multi' },
          { key: 'avx_guard_cpu_avx', value: 'true' },
          { key: 'avx_guard_cpu_avx2', value: 'true' },
          { key: 'avx_guard_last_run', value: '2026-01-30T12:00:00Z' }
        ]
      })
      .mockResolvedValueOnce({
        rows: [{ pg_version: 'PostgreSQL 18.4 on x86_64-pc-linux-musl, compiled by gcc (Alpine 14.2.0) 14.2.0, 64-bit' }]
      })
      .mockResolvedValueOnce({
        rows: [{ extversion: '0.8.6' }]
      })
      .mockResolvedValueOnce({ rows: [{ version_num: 180004 }] });

    const response = await request(app)
      .get('/api/system/status')
      .set('Authorization', 'Bearer test-token');

    expect(response.status).toBe(200);
    expect(response.body.postgres).toEqual({ versionNum: 180004, major: 18, minimumMajor: 18, supported: true });
    expect(db.query).toHaveBeenLastCalledWith("SELECT current_setting('server_version_num')::int AS version_num");
    expect(response.body.pgvector).toEqual({
      build: 'multi',
      selectedVariant: 'avx2',
      cpuAvx: 'true',
      cpuAvx2: 'true',
      lastChecked: '2026-01-30T12:00:00Z',
      selection: { status: 'legacy', report: null }
    });
    expect(response.body.postgresVersion).toBe('18.4');
    expect(response.body.pgvectorVersion).toBe('0.8.6');
  });

  test('returns null pgvector when settings lookup fails', async () => {
    db.query
      .mockRejectedValueOnce(new Error('settings table missing'))
      .mockRejectedValueOnce(new Error('connection failed'))
      .mockRejectedValueOnce(new Error('connection failed'))
      .mockRejectedValueOnce(new Error('connection failed'));

    const response = await request(app)
      .get('/api/system/status')
      .set('Authorization', 'Bearer test-token');

    expect(response.status).toBe(200);
    expect(response.body.pgvector).toBeNull();
    expect(response.body.postgresVersion).toBeNull();
    expect(response.body.postgres).toBeNull();
    expect(response.body.pgvectorVersion).toBeNull();
  });

  test('reports a server below the minimum as unsupported without failing the status read', async () => {
    db.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ pg_version: 'PostgreSQL 17.4 on x86_64-pc-linux-gnu' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ version_num: 170004 }] });
    const response = await request(app).get('/api/system/status');
    expect(response.status).toBe(200);
    expect(response.body.postgresVersion).toBe('17.4');
    expect(response.body.postgres).toEqual({ versionNum: 170004, major: 17, minimumMajor: 18, supported: false });
  });

  test.each([[{ rows: [] }], [{ rows: [{ version_num: 'not a number' }] }]])('reports an unreadable server version as null: %j', async versionResult => {
    db.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce(versionResult);
    const response = await request(app).get('/api/system/status');
    expect(response.status).toBe(200);
    expect(response.body.postgres).toBeNull();
  });

  test('projects current startup evidence without leaking unknown persisted fields', async () => {
    const report = createPgvectorSelectionReport({ environment: {
      CLASSIFARR_PGVECTOR_BUILD: 'multi', CLASSIFARR_PGVECTOR_VARIANT_SELECTED: 'generic',
      CLASSIFARR_PGVECTOR_SELECTION_SOURCE: 'embedded_entrypoint', CLASSIFARR_PGVECTOR_SELECTION_REASON: 'staging_disabled',
      CLASSIFARR_PGVECTOR_SELECTION_AT: '2026-01-30T12:00:00Z',
    }, cpu: { hasAvx: true, hasAvx2: true }, databaseStartedAt: '2026-01-30T12:01:00Z' });
    const values = {
      avx_guard_pgvector_build: report.build, avx_guard_pgvector_selected: report.selectedVariant,
      avx_guard_cpu_avx: report.cpuAvx, avx_guard_cpu_avx2: report.cpuAvx2, avx_guard_last_run: report.recordedAt,
      [PGVECTOR_REPORT_KEY]: JSON.stringify({ ...report, privateHost: 'do-not-return' }),
    };
    db.query.mockResolvedValueOnce({ rows: Object.entries(values).map(([key, value]) => ({ key, value,
      database_started_at: new Date(report.databaseStartedAt) })) }).mockResolvedValue({ rows: [] });
    const response = await request(app).get('/api/system/status');
    expect(response.status).toBe(200);
    expect(response.body.pgvector.selection).toEqual({ status: 'current_process', report });
    expect(JSON.stringify(response.body)).not.toContain('do-not-return');
  });
});
