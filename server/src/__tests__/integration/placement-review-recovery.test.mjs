/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { getPool } from './setup.mjs';
import { restorePlacementReview } from '../../services/classificationPlacementReviewRecovery.mjs';

let client;
beforeEach(async () => {
  client = await getPool().connect();
  await client.query(`CREATE TEMP TABLE classification_history (id integer, method text, status text,
    library_id integer, library_name text, pending_reason text, policy_question jsonb, metadata jsonb);
    INSERT INTO classification_history VALUES
    (1,'exact_match','completed',2,'Destination',NULL,NULL,'{"preserve":true}'),
    (2,'exact_match','routed',2,'Destination',NULL,NULL,'{}'),
    (3,'policy_auto','completed',2,'Destination',NULL,NULL,'{"preserve":true}');`);
});
afterEach(() => { client?.release(true); client = null; });

const row = async id => (await client.query('SELECT * FROM classification_history WHERE id=$1', [id])).rows[0];
const question = { question: 'Choose a destination', context: "Quotes ' remain data" };
const askQuestion = jest.fn(async ({ result }) => {
  result.policy_question = question;
  result.pending_reason = 'Confirmation needed';
});
const restore = (classificationId, method, options = {}) => {
  const result = { method, needs_clarification: false };
  return restorePlacementReview({ classificationId, metadata: {}, result, ...options }, {
    db: client, ensureDecisionQuestion: askQuestion }).then(() => result);
};

test.each([
  ['a remembered placement that was stopped', 1, 'exact_match', undefined],
  ['any placement held by asking first', 3, 'policy_auto', 'confirmation_required'],
])('%s returns to review without erasing evidence', async (_name, id, method, reason) => {
  const result = await restore(id, method, { reason });
  expect(result.needs_clarification).toBe(true);
  expect(await row(id)).toMatchObject({ status: 'awaiting_decision', library_id: null, library_name: null,
    pending_reason: 'Confirmation needed', policy_question: question, metadata: { preserve: true } });
});

test.each([
  ['a placement that was already sent', 2, 'exact_match', undefined],
  ['a row saved by a different method', 3, 'exact_match', undefined],
  ['a normal result that simply scored too low', 3, 'policy_auto', 'threshold_not_met'],
])('leaves %s alone', async (_name, id, method, reason) => {
  const before = await row(id);
  await restore(id, method, { reason });
  expect(await row(id)).toEqual(before);
});
