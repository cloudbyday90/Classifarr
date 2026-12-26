/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createPolicyEngineIntegrationFixture } from '../setup/createPolicyEngineIntegrationFixture.mjs';
import { createIntegrationDatabaseModuleMock, createIntegrationTestApp } from './setup.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { default: db } = await import('../../config/database.mjs');
const { router } = await import('../../routes/policies.mjs');
const { readAutomaticThresholdDetails } = await import('../../services/automaticPlacementThreshold.mjs');
const { policyEngine } = await import('../../services/policyEngine.mjs');
const { loadPolicyPurposeCoverageReviewRecords } = await import('../../services/policyPurposeCoverageReviewPersistence.mjs');
const { getPolicyQuestionContextVersion } = await import('../../utils/policyQuestionContext.mjs');

const REVIEW = { auto_classify_threshold: 85, prompt_threshold: 65, trust_patterns: false, trust_rag: true, trust_history: false,
  combination_mode: 'average', kept: { by: ['nobody', 'here'], since: null } };
const NOT_REPLACED = { quality_profile_id: 4, target_status: 'configured' };

let policy, role;
const client = request(createIntegrationTestApp({ basePath: '/api/policies', router,
  middleware: [(req, _res, next) => { req.user = { id: 1, username: 'operator', role }; next(); }] }));

beforeAll(() => db.query("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'operator', 'invented', 'admin') ON CONFLICT DO NOTHING"));
beforeEach(async () => {
  role = 'admin';
  policy = await createPolicyEngineIntegrationFixture(db, { libraryName: 'Invented Shelf', libraryExternalIdPrefix: 'threshold-change',
    presetKeyPrefix: 'threshold_change', policyValues: { auto_classify_threshold: 90, prompt_threshold: 75 } });
});
afterEach(async () => {
  await policy.cleanup();
  await saveSetting('85');
});

const saveSetting = value => db.query("UPDATE confidence_settings SET setting_value = $1 WHERE setting_key = 'policy_auto_classify_threshold'", [value]);

/** A policy whose purpose is stored in revision 3, with a rule and a target that a change must carry over. */
async function storePurpose(review = REVIEW) {
  await db.query(`WITH intent AS (
      INSERT INTO policy_intents (policy_id, library_id, schema_version, intent_version, active, source, inference_state, review_behavior, validation_status)
      VALUES ($1, $2, 1, 3, true, 'native_intent', 'inferred', $3::jsonb, 'valid') RETURNING id
    ), target AS (
      INSERT INTO policy_intent_routing_targets (intent_id, library_id, quality_profile_id, target_status) SELECT id, $2, $4, $5 FROM intent
    )
    INSERT INTO policy_intent_rules (intent_id, intent_role, collection, signal_type, operator, values, constraint_mode, semantics, source, inference_state)
    SELECT id, 'purpose', 'purpose', 'genres', 'require_any', '{"require_any":["invented term"]}', 'advisory', 'identity', 'media_server_library_profile', 'inferred'
    FROM intent`, [policy.policyId, policy.libraryId, JSON.stringify(review), NOT_REPLACED.quality_profile_id, NOT_REPLACED.target_status]);
}

const change = (value, { revision = 3, key = randomUUID() } = {}) => client.post(`/api/policies/${policy.policyId}/native-intent/changes`)
  .set('Idempotency-Key', `"${key}"`).send({ expected_revision: revision, change_commands: [{ command_id: 'update_automatic_threshold', values: [value] }] });

async function readStored() {
  const { rows } = await db.query(`SELECT intent.intent_version, intent.active, intent.review_behavior, target.quality_profile_id, target.target_status,
      (SELECT jsonb_agg(to_jsonb(rule) - ARRAY['id', 'intent_id', 'created_at']) FROM policy_intent_rules rule WHERE rule.intent_id = intent.id) AS rules
    FROM policy_intents intent LEFT JOIN policy_intent_routing_targets target ON target.intent_id = intent.id
    WHERE intent.policy_id = $1 ORDER BY intent.intent_version`, [policy.policyId]);
  return rows;
}
const readPolicyRow = async () => (await db.query('SELECT * FROM library_policies WHERE id = $1', [policy.policyId])).rows[0];

/** The policy's own threshold as each reader of it has it: the policy engine, a placement, the list and the editor. */
async function readEverywhere() {
  const { body: list } = await client.get('/api/policies').expect(200);
  const { body: opened } = await client.get(`/api/policies/${policy.policyId}`).expect(200);
  const listed = list.find(({ id }) => id === policy.policyId).automatic_threshold;
  expect(opened.automatic_threshold).toEqual(listed);
  const placement = (await readAutomaticThresholdDetails(db, [policy.libraryId])).get(policy.libraryId);
  expect(listed).toMatchObject(placement);
  const engine = (await policyEngine.getActivePolicies()).find(({ id }) => id === policy.policyId);
  return { engine: engine.auto_classify_threshold, placement: placement.policy, listed };
}

describe('a policy with a stored purpose', () => {
  test('gets the new threshold everywhere, and nothing else of it changes', async () => {
    await storePurpose();
    expect(await readEverywhere()).toEqual({ engine: 85, placement: 85,
      listed: { policy: 85, settings: 85, automatic: 85, confirmation: 65, revision: 3 } });
    const [before] = await readStored();
    const row = await readPolicyRow(), coverage = await loadPolicyPurposeCoverageReviewRecords({ db, limit: 50 });
    const reference = { policyIds: [policy.policyId], libraryIds: [policy.libraryId] };
    const questionsAreFrom = await getPolicyQuestionContextVersion(db, reference);
    expect(coverage).not.toEqual([]);

    const { body } = await change(70).expect(200);

    expect(body.change).toMatchObject({ applied: true, newIntentVersion: 4, appliedCommandIds: ['update_automatic_threshold'] });
    expect(await readStored()).toEqual([
      { ...before, active: false },
      { ...before, intent_version: 4, review_behavior: { ...REVIEW, auto_classify_threshold: 70 } },
    ]);
    expect(before.rules).toHaveLength(1);
    expect(before).toMatchObject(NOT_REPLACED);
    expect(await readEverywhere()).toEqual({ engine: 70, placement: 70,
      listed: { policy: 70, settings: 85, automatic: 85, confirmation: 65, revision: 4 } });
    expect(await readPolicyRow()).toEqual(row);
    expect(await getPolicyQuestionContextVersion(db, reference)).toBe(questionsAreFrom);
    expect(await loadPolicyPurposeCoverageReviewRecords({ db, limit: 50 })).toEqual(coverage);
    const { rows: receipts } = await db.query(`SELECT receipt.actor_id, receipt.applied_command_ids, event.actor_id AS event_actor_id, event.summary
      FROM policy_native_intent_change_receipts receipt JOIN policy_intent_migration_events event ON event.id = receipt.migration_event_id
      WHERE receipt.policy_id = $1`, [policy.policyId]);
    expect(receipts).toEqual([{ actor_id: 1, applied_command_ids: ['update_automatic_threshold'], event_actor_id: 1,
      summary: 'Applied 1 change command(s): update_automatic_threshold' }]);
  });

  test.each([
    ['its own', REVIEW, 65, 70], ['its own above the one of the policy row', { ...REVIEW, prompt_threshold: 80 }, 80, 80],
    ['the one of the policy row when it has none', { trust_rag: true }, 75, 75],
  ])('cannot be placed without asking from below the score that it asks to confirm: %s', async (_name, review, confirmation, lowest) => {
    await storePurpose(review);
    const stored = await readStored();
    if (lowest > 70) {
      const { body } = await change(lowest - 1).expect(400);
      expect(body).toMatchObject({ code: 'POLICY_AUTOMATIC_THRESHOLD_BELOW_CONFIRMATION', error: expect.stringContaining(String(confirmation)) });
      expect(await readStored()).toEqual(stored);
    }
    await change(lowest).expect(200);
    expect((await readStored()).at(-1).review_behavior).toEqual({ ...review, auto_classify_threshold: lowest });
  });

  test('keeps what somebody else saved in the meantime', async () => {
    await storePurpose();
    await change(90).expect(200);
    const stored = await readStored();
    const { body } = await change(75).expect(409);
    expect(body.code).toBe('POLICY_NATIVE_INTENT_CHANGE_STALE_REVISION');
    expect(await readStored()).toEqual(stored);
  });

  test('gets one new revision when the answer was lost and the same change is sent again', async () => {
    await storePurpose();
    const key = randomUUID();
    await change(90, { key }).expect(200);
    const { body } = await change(90, { key }).expect(200);
    expect(body.change).toMatchObject({ replayed: true, newIntentVersion: 4, appliedCommandIds: ['update_automatic_threshold'] });
    expect(await readStored()).toHaveLength(2);
    await change(75, { key }).expect(422);
    expect(await readStored()).toHaveLength(2);
  });

  test('takes the threshold together with every other kind of change in one revision', async () => {
    await storePurpose();
    const others = ['update_hard_limits', 'update_avoid_rules', 'update_helpful_matches', 'update_routing_target'].map(command_id => ({ command_id, values: [] }));
    const purpose = { command_id: 'update_purpose', values: [{ signal_type: 'genres', operator: 'require_any',
      values: { require_any: ['other term'] }, constraint_mode: 'advisory', semantics: 'identity' }] };
    await client.post(`/api/policies/${policy.policyId}/native-intent/changes`).set('Idempotency-Key', `"${randomUUID()}"`)
      .send({ expected_revision: 3, change_commands: [purpose, ...others, { command_id: 'update_automatic_threshold', values: [95] }] }).expect(200);
    expect((await readStored()).at(-1)).toMatchObject({ intent_version: 4, active: true, review_behavior: { ...REVIEW, auto_classify_threshold: 95 },
      rules: [{ values: { require_any: ['other term'] } }] });
  });

  test('is not changed by anybody who is not an administrator, nor by a value that is not offered', async () => {
    await storePurpose();
    const stored = await readStored();
    await change(65).expect(400);
    await change(96).expect(400);
    role = 'user';
    await change(90).expect(403);
    expect(await readStored()).toEqual(stored);
  });

  test('is not changed through the older way of saving a policy', async () => {
    await storePurpose();
    const { body } = await client.put(`/api/policies/${policy.policyId}`).send({ auto_classify_threshold: 80 }).expect(409);
    expect(body.code).toBe('POLICY_NATIVE_INTENT_LEGACY_WRITE_BLOCKED');
    expect(await readEverywhere()).toMatchObject({ engine: 85, placement: 85 });
  });
});

test('an older policy gets the new threshold everywhere, and nothing else of it changes', async () => {
  const { updated_at: _before, ...before } = await readPolicyRow();
  expect((await readEverywhere()).listed).toEqual({ policy: 90, settings: 85, automatic: 90, confirmation: 75, revision: null });
  await client.put(`/api/policies/${policy.policyId}`).send({ auto_classify_threshold: 80 }).expect(200);
  const { updated_at: _after, ...after } = await readPolicyRow();
  expect(after).toEqual({ ...before, auto_classify_threshold: 80 });
  expect(await readEverywhere()).toEqual({ engine: 80, placement: 80,
    listed: { policy: 80, settings: 85, automatic: 85, confirmation: 75, revision: null } });
  await client.put(`/api/policies/${policy.policyId}`).send({ auto_classify_threshold: 70 }).expect(400);
  await saveSetting('');
  const { body } = await client.get(`/api/policies/${policy.policyId}`).expect(200);
  expect(body.automatic_threshold).toEqual({ policy: 80, settings: null, automatic: null, confirmation: 75, revision: null });
});
