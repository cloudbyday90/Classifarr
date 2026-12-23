/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';
import { interruptingDbClient } from '../../scripts/uuidRehearsal/interruption.mjs';
import { assessReconcileSteps, collectReconcileSteps, reconcileToCompletion, RECONCILE_STEP_LIMIT_MS }
  from '../../scripts/uuidRehearsal/migrationStep.mjs';
import { createReconcileRegistry } from '../../services/uuidReconcile/registry.mjs';

describe('how long each preparation step took', () => {
  const steps = () => {
    const collected = collectReconcileSteps();
    collected.record({ referenceId: 'a.id', durationMs: 120.4 });
    collected.record({ referenceId: 'a.id', durationMs: 1000 });
    collected.record({ referenceId: 'b.id', durationMs: 30 });
    return collected;
  };

  test('the slowest step of every enrolment is kept', () => {
    expect(RECONCILE_STEP_LIMIT_MS).toBe(1000);
    expect(steps().summary()).toEqual([{ referenceId: 'a.id', steps: 2, slowestMs: 1000 }, { referenceId: 'b.id', steps: 1, slowestMs: 30 }]);
  });

  test('at full size a step over one second fails the rehearsal and names what needs an index; smaller runs only record', () => {
    expect(assessReconcileSteps({ steps: steps().summary(), enforced: true })).toMatchObject({ status: 'passed' });
    const slow = steps();
    slow.record({ referenceId: 'b.id', durationMs: 1001 });
    const failed = assessReconcileSteps({ steps: slow.summary(), enforced: true });
    expect(failed.status).toBe('failed');
    expect(failed.detail).toMatch(/b\.id took 1001 ms.*index/);
    expect(failed.detail).not.toContain('a.id');
    expect(assessReconcileSteps({ steps: slow.summary(), enforced: false })).toMatchObject({ status: 'recorded' });
    expect(assessReconcileSteps({ steps: [], enforced: true })).toMatchObject({ status: 'recorded' });
  });

  test('every step is timed, a failed one too', async () => {
    const registry = createReconcileRegistry([{ referenceId: 'a.id', domain: 'alpha', mode: 'fill_own_uid', table: 'a', keyColumns: ['id'],
      uidColumn: 'uid', createdAt: null }]);
    const query = jest.fn(async text => {
      if (/to_regclass/.test(text)) return { rows: [{ present: true }] };
      if (/WITH ORDINALITY/.test(text)) return { rows: [{ position: 1, status: 'pending', reverify_due: null }] };
      return { rows: [] };
    });
    const recorded = [];
    let calls = 0;
    const runBatch = async () => {
      calls += 1;
      if (calls === 1) return { outcome: 'filled' };
      throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
    };
    await expect(reconcileToCompletion({ pool: { connect: async () => ({ query, release: () => {} }) }, registry, runBatch,
      onStep: step => recorded.push(step) })).rejects.toThrow('The reconciler failed on a.id: batch_timeout');
    expect(recorded).toEqual([{ referenceId: 'a.id', durationMs: expect.any(Number) }, { referenceId: 'a.id', durationMs: expect.any(Number) }]);
  });
});

describe('an interruption that arrives while the SQL is finishing', () => {
  test('the attempt waits for the session to be ended, so it can never commit first', async () => {
    const SQL = 'ALTER TABLE probe ADD COLUMN x int';
    let finishSql;
    let terminated = false;
    const statements = [];
    const client = { on: () => {}, off: () => {}, release: () => {}, query: jest.fn(async text => {
      statements.push(text);
      if (/pg_backend_pid/.test(text)) return { rows: [{ pid: 7 }] };
      if (text === SQL) return new Promise(resolve => { finishSql = () => resolve({ rows: [] }); });
      if (terminated) throw Object.assign(new Error('terminating connection'), { code: '57P01' });
      return { rows: [] };
    }) };
    // The server ends the session only after the SQL has finished.
    const adminPool = { query: async () => {
      finishSql();
      await new Promise(resolve => { setTimeout(resolve, 20); });
      terminated = true;
      return { rows: [{ terminated: true }] };
    } };
    const record = {};
    const db = interruptingDbClient({ pool: { connect: async () => client }, adminPool, sql: SQL, point: 'during_sql', delayMs: 1, record });
    await expect(db.withTransaction(async session => {
      await session.query(SQL);
      await session.query('INSERT INTO schema_migrations (filename) VALUES ($1)', ['x.sql']);
    })).rejects.toThrow('terminating connection');
    expect(statements).not.toContain('COMMIT');
    expect(record).toMatchObject({ actualPoint: 'during_sql', terminated: true });
  });
});
