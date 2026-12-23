/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { test, expect } from '@jest/globals';
import { createIntegrationDatabaseModuleMock } from './setup.mjs';
import { readBacklogTasks } from '../../scripts/installationBacklogEvidence.mjs';

const db = createIntegrationDatabaseModuleMock();

test.each(['UTC', 'Etc/GMT-7', 'Etc/GMT+11', 'America/New_York'])('backlog lease and completion times are real instants in %s', async timeZone => {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('timezone',$1,true)", [timeZone]);
    await client.query(`CREATE TEMP TABLE installation_backlog_dispatch (task_id integer PRIMARY KEY, starts integer NOT NULL,
      completions integer NOT NULL, last_started_at timestamp, first_completed_at timestamp) ON COMMIT DROP`);
    const { rows: [task] } = await client.query(`INSERT INTO task_queue(task_type,status,payload,started_at,visible_at)
      VALUES('metadata_enrichment','processing','{"itemId":1,"source_library_id":2147483000,"media":{"media_type":"movie"}}',
        NOW(),NOW()+INTERVAL '10 minutes') RETURNING id`);
    await client.query("INSERT INTO installation_backlog_dispatch VALUES($1,1,1,NOW(),NOW()+INTERVAL '1 second')", [task.id]);
    const { rows: [clock] } = await client.query('SELECT (extract(epoch FROM NOW())*1000)::double precision AS now_ms');

    const [row] = await readBacklogTasks(client, [2147483000]);

    expect(row.id).toBe(task.id);
    expect(row.started_ms).toBe(clock.now_ms);
    expect(row.visible_ms - row.started_ms).toBe(600000);
    expect(row.last_started_ms).toBe(row.started_ms);
    expect(row.completed_ms - row.last_started_ms).toBe(1000);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});
