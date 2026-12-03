/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { createIntegrationDatabaseModuleMock, createIntegrationTestApp } from './setup.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { default: db } = await import('../../config/database.mjs');
const { authenticateToken, requireAdmin } = await import('../../middleware/auth.mjs');
const { generateAccessToken } = await import('../../services/auth.mjs');
const { registerHistoryRoutes } = await import('../../routes/classificationRouteHistory.mjs');
const { classificationOutcomeService } = await import('../../services/classificationOutcomeService.mjs');

test('legacy numeric retry-task references stay exact during unrelated edits and History reads', async () => {
  const earlier = '9007199254740992';
  const latest = '9007199254740993';
  const maximum = '9223372036854775807';
  await db.query(`INSERT INTO task_queue (id, task_type, payload, status, source)
    SELECT id, 'classification', '{}'::jsonb, 'completed', 'integration'
    FROM unnest($1::bigint[]) AS fixture(id)`, [[earlier, latest, maximum]]);
  await db.query(`WITH links AS (SELECT
    jsonb_build_object('type','retried','source','earlier_retry','replacement_task_id',$1::bigint) AS first,
    jsonb_build_object('type','retried','source','manual_retry','replacement_task_id',$2::bigint,
      'replacement_classification_id',$3::bigint) AS latest)
    INSERT INTO classification_history (id,title,tmdb_id,media_type,method,status,created_at,metadata)
    SELECT 141,'Earlier Legacy Retry Task',910123,'movie','policy_engine','reclassified',TIMESTAMP '2026-12-01 00:00:00',
      jsonb_build_object('classification_details',jsonb_build_object('outcome_link',first))
    FROM links
    UNION ALL
    SELECT 142,'Current Legacy Retry Task',910123,'movie','policy_engine','reclassified',TIMESTAMP '2026-12-01 00:00:00',
      jsonb_build_object('classification_details',jsonb_build_object('outcome_link',latest,
        'outcome_path',jsonb_build_object('transitions',jsonb_build_array(first,latest))))
    FROM links
    UNION ALL
    SELECT 143,'Maximum Legacy Retry Task',910124,'movie','policy_engine','reclassified',TIMESTAMP '2026-12-01 00:00:00',
      jsonb_build_object('classification_details',jsonb_build_object('outcome_link',
        jsonb_build_object('replacement_task_id',$3::bigint)))
    FROM links`, [earlier, latest, maximum]);

  const router = express.Router();
  registerHistoryRoutes(router, { db });
  const http = request(createIntegrationTestApp({
    basePath: '/api/classification', router, middleware: [authenticateToken, requireAdmin],
  }));
  const token = await generateAccessToken({ id: 1, username: 'retry-task-reader', role: 'admin' });
  const authorization = `Bearer ${token}`;
  const list = await http.get('/api/classification/history').set('Authorization', authorization)
    .query({ search: 'Legacy Retry Task' }).expect('Cache-Control', 'no-store').expect(200);
  const current = list.body.data.find(({ id }) => id === 142);
  const detail = await http.get('/api/classification/history/142').set('Authorization', authorization)
    .expect('Cache-Control', 'no-store').expect(200);
  const maxRow = list.body.data.find(({ id }) => id === 143);
  const currentOutcome = current.metadata.classification_details.outcome_link;

  const result = await classificationOutcomeService.recordOutcome(142, { routing: { routed: false } });
  expect(result.updated).toBe(true);
  await expect(classificationOutcomeService.recordOutcome(143, { routing: { routed: false } }))
    .resolves.toMatchObject({ updated: true, outcome: { replacement_task_id: maximum } });
  const { rows: [saved, savedMaximum] } = await db.query(`SELECT
    metadata #>> '{classification_details,outcome_link,replacement_task_id}' AS task,
    metadata #>> '{classification_details,outcome_link,replacement_classification_id}' AS history,
    metadata #>> '{classification_details,outcome_path,first_outcome,replacement_task_id}' AS first,
    metadata #>> '{classification_details,outcome_path,latest_outcome,replacement_task_id}' AS latest,
    metadata #>> '{classification_details,outcome_path,transitions,0,replacement_task_id}' AS first_transition,
    metadata #>> '{classification_details,outcome_path,transitions,1,replacement_task_id}' AS latest_transition,
    jsonb_typeof(metadata #> '{classification_details,outcome_link,replacement_task_id}') AS task_type,
    jsonb_typeof(metadata #> '{classification_details,outcome_link,replacement_classification_id}') AS history_type
    FROM classification_history WHERE id IN (142,143) ORDER BY id`);

  expect({
    summary: currentOutcome.replacement_task_id,
    detail: detail.body.metadata.classification_details.outcome_link.replacement_task_id,
    timeline: current.history_events.map(event => event.outcome.replacement_task_id),
    maximum: maxRow.metadata.classification_details.outcome_link.replacement_task_id,
    history: currentOutcome.replacement_classification_id,
    eventHistory: current.history_events[1].outcome.replacement_classification_id,
    writtenReference: result.outcome.replacement_task_id,
    writtenHistory: result.outcome.replacement_classification_id,
    saved,
  }).toEqual({
    summary: latest,
    detail: latest,
    timeline: [earlier, latest],
    maximum,
    history: maximum,
    eventHistory: maximum,
    writtenReference: latest,
    writtenHistory: maximum,
    saved: { task: latest, history: maximum, first: earlier, latest, first_transition: earlier,
      latest_transition: latest, task_type: 'number', history_type: 'number' },
  });
  expect(savedMaximum).toMatchObject({ task: maximum, task_type: 'number' });
  expect(detail.body).not.toHaveProperty('history_replacement_references');
  expect(current).not.toHaveProperty('history_replacement_references');
});
