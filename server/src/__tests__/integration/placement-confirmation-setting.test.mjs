/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { createIntegrationDatabaseModuleMock } from './setup.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { default: db } = await import('../../config/database.mjs');
const { createGeneralSettingsHandlers } = await import('../../routes/helpers/generalSettingsHandlers.mjs');
const { evaluateClassificationRouteSafety, buildClassificationRouteSafetyProjection } =
  await import('../../services/classificationRouteSafetyGate.mjs');
const { isRequireAllConfirmationsEnabled } = await import('../../services/clarificationThresholdManager.mjs');
const { registerHistoryRoutes } = await import('../../routes/classificationRouteHistory.mjs');
const { CLASSIFICATION_METHODS } = await import('../../constants/classificationMethods.mjs');
const { errorHandler } = await import('../../middleware/errorHandler.mjs');

const refreshFromDatabase = jest.fn(async () => {});
const handlers = createGeneralSettingsHandlers({ db, runtimeSettings: { refreshFromDatabase } });
const app = express();
app.use(express.json());
app.get('/placement-confirmation', handlers.getPlacementConfirmation);
app.put('/placement-confirmation', handlers.updatePlacementConfirmation);
registerHistoryRoutes(app, { db });
app.use(errorHandler);
const http = request(app);

const certain = { library: { id: 1, name: 'Invented' }, method: 'policy_auto', confidence: 95,
  policyResult: { action: 'auto_classify', library: { library_id: 1 } } };
const saveHistory = (method, details, { age = '1 day', clarification = null } = {}) => db.query(`
  INSERT INTO classification_history (title, media_type, method, status, metadata, clarification_status, created_at)
  VALUES ('Invented', 'movie', $1, 'awaiting_decision', $2::jsonb, $3, NOW() - $4::interval)`,
[method, JSON.stringify({ classification_details: details }), clarification, age]);
const heldBy = result => ({ route_safety: buildClassificationRouteSafetyProjection(
  evaluateClassificationRouteSafety({ result, requireAllConfirmations: true })) });

beforeEach(async () => {
  await db.query('DELETE FROM classification_history');
  await db.query("UPDATE settings SET value = 'false' WHERE key = 'require_all_confirmations'");
  refreshFromDatabase.mockClear();
});

describe('the "ask before every placement" setting', () => {
  test('reports and changes the one existing setting', async () => {
    expect((await http.get('/placement-confirmation').expect('Cache-Control', 'no-store').expect(200)).body)
      .toEqual({ enabled: false, held_back_count: 0, held_back_window_days: 30 });

    expect((await http.put('/placement-confirmation').send({ enabled: true }).expect(200)).body.enabled).toBe(true);
    expect(await isRequireAllConfirmationsEnabled()).toBe(true);
    expect(refreshFromDatabase).toHaveBeenCalledTimes(1);

    expect((await http.put('/placement-confirmation').send({ enabled: false }).expect(200)).body.enabled).toBe(false);
    expect(await isRequireAllConfirmationsEnabled()).toBe(false);
  });

  test.each([{}, { enabled: 'true' }, { enabled: null }, { enabled: 1 }, []])('refuses %j and changes nothing', async body => {
    await http.put('/placement-confirmation').send(body).expect(400);
    expect(await isRequireAllConfirmationsEnabled()).toBe(false);
    expect(refreshFromDatabase).not.toHaveBeenCalled();
  });

  test('counts only placements that asking first held back in the last 30 days', async () => {
    await saveHistory('policy_auto', heldBy(certain));
    await saveHistory('exact_match', { routing: 'confirmation_required' });
    await saveHistory('policy_auto', heldBy(certain), { age: '29 days' });

    // Held for another reason as well, already in a library, too old, or replaced by a newer decision.
    await saveHistory('policy_recheck', heldBy({ ...certain, method: 'ai_verified' }));
    await saveHistory('existing_media', { routing: 'confirmation_required' });
    await saveHistory('source_library', { routing: 'already_in_library' });
    await saveHistory('policy_auto', heldBy(certain), { age: '31 days' });
    await saveHistory('policy_auto', heldBy(certain), { clarification: 'superseded' });
    await saveHistory('signal_calculation', { routing: 'threshold_not_met' });

    expect((await http.get('/placement-confirmation').expect(200)).body.held_back_count).toBe(3);
  });
});

describe('the method list for History', () => {
  test('offers what the server produces, and older methods only while saved rows still use them', async () => {
    const produced = CLASSIFICATION_METHODS.filter(method => method.produced).map(({ value, label }) => ({ value, label }));
    expect((await http.get('/history-methods').expect(200)).body).toEqual({ methods: produced });

    await saveHistory('rule_match', {});
    const { body } = await http.get('/history-methods').expect(200);
    expect(body.methods).toEqual([...produced, { value: 'rule_match', label: 'Rule Match' }]);
  });
});
