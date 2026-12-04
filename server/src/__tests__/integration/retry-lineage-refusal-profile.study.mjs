/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterAll, beforeAll, expect, test } from '@jest/globals';
import { performance } from 'node:perf_hooks';
import {
  assessRetainedRetryLineageRefusalCoverage, assessRetryLineageRefusals,
} from '../../scripts/retryLineageRefusalAssessment.mjs';
import { createReadinessDatabase } from '../helpers/readinessDatabase.mjs';
import { olderRefusals, prepareRetryRefusalProfile, queueRows, seedRetryRefusalProfile } from '../helpers/retryLineageRefusalProfileFixture.mjs';

const repetitions = 20;
const round = ms => Number(ms.toFixed(2));
let database;

beforeAll(() => { database = createReadinessDatabase({ max: 1 }); });
afterAll(async () => { await database.pool.end(); });

const profiles = [
  { name: 'quiet', recent: 0, assessed: 0, proof: 0, matchingSource: 0, matchingOwners: 0, open: 0 },
  { name: 'sparse', recent: 12, assessed: 12, proof: 9, matchingSource: 7, matchingOwners: 8, open: 6 },
  { name: 'burst', recent: 180, assessed: 100, proof: 75, matchingSource: 60, matchingOwners: 64, open: 51 },
];

test('measure coverage and read latency at the default queue row cap', async () => {
  await seedRetryRefusalProfile(database);
  const { rows: [runtime] } = await database.query("SELECT current_setting('server_version') AS postgres");
  const results = [];
  for (const profile of profiles) {
    const population = await prepareRetryRefusalProfile(database, profile.recent);
    expect(population).toEqual({ total: queueRows, refusals: olderRefusals + profile.recent });
    const latencies = [];
    for (let iteration = 0; iteration <= repetitions; iteration++) {
      const start = performance.now();
      const report = await assessRetryLineageRefusals(database);
      latencies.push(performance.now() - start);
      expect(report.coverage).toMatchObject({
        queueRows: 1000, olderRowsOutsideWindow: true, refusalsInWindow: profile.recent,
        assessed: profile.assessed, moreRefusalsInWindow: profile.recent > profile.assessed,
      });
      expect(report.counts).toMatchObject({
        proof: { valid: profile.proof, missing: profile.assessed - profile.proof, invalid: 0 },
        sourceLink: { matches: profile.matchingSource },
        requestOwners: { matches: profile.matchingOwners },
        webhookOwners: { matches: profile.proof },
        completeOpenEvidence: profile.open,
      });
    }
    const [firstCall, ...repeated] = latencies;
    repeated.sort((left, right) => left - right);
    const retained = await assessRetainedRetryLineageRefusalCoverage(database);
    expect(retained.coverage).toMatchObject({ retainedQueueRows: population.total, retainedRefusals: population.refusals,
      outsideQueueWindow: olderRefusals, beyondRefusalLimitInWindow: profile.recent - profile.assessed,
      assessed: profile.assessed });
    expect(retained.counts.completeOpenEvidence).toBe(profile.open);
    results.push({ profile: profile.name, totalQueueRows: population.total,
      retainedRefusals: population.refusals, recentRefusals: profile.recent, assessed: profile.assessed,
      completeOpenEvidence: profile.open, repetitions, firstCallMs: round(firstCall),
      medianMs: round((repeated[9] + repeated[10]) / 2), p95Ms: round(repeated[18]), maxMs: round(repeated.at(-1)) });
  }
  const additional = 250_000 - queueRows;
  await database.query(`INSERT INTO task_queue (id, task_type, status, payload)
    SELECT id, 'classification', 'completed', '{}'::jsonb FROM generate_series(1, $1::integer) AS rows(id)`, [additional]);
  expect((await assessRetainedRetryLineageRefusalCoverage(database)).coverage).toMatchObject({
    retainedQueueRows: 250_000, retainedRefusals: 260, outsideQueueWindow: 80, beyondRefusalLimitInWindow: 80, assessed: 100,
  });
  await database.query("INSERT INTO task_queue (id, task_type, status, payload) VALUES ($1, 'classification', 'completed', '{}'::jsonb)",
    [additional + 1]);
  await expect(assessRetainedRetryLineageRefusalCoverage(database)).rejects.toThrow('retry_lineage_refusal_snapshot_over_limit');
  process.stdout.write(`${JSON.stringify({ version: 'retry_refusal_profile_v1', scope: 'disposable_synthetic',
    node: process.version, postgres: runtime.postgres, results })}\n`);
});
