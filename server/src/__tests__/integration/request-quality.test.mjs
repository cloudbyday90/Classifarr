/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeAll, beforeEach, expect, jest, test } from '@jest/globals';
import { GENERATED_SETUPS } from '../fixtures/generatedInstallations.mjs';
import { toRequestBody } from '../fixtures/libraryContentsDatabase.mjs';
import { createPolicyEngineIntegrationFixture } from '../setup/createPolicyEngineIntegrationFixture.mjs';
import { createIntegrationDatabaseModuleMock } from './setup.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { default: db } = await import('../../config/database.mjs');
const { classificationService } = await import('../../services/classification.mjs');
const { buildRetryPayload } = await import('../../utils/classificationRetryPayloads.mjs');

const { titles } = GENERATED_SETUPS.different_contents(5);
let nextTitle = 0;

beforeAll(async () => {
  await db.query('DELETE FROM ai_provider_config');
  await createPolicyEngineIntegrationFixture(db, { libraryName: 'Invented Shelf', libraryExternalIdPrefix: 'request-quality', presetKeyPrefix: 'request_quality',
    presetSignals: { keywords: { require_any: ['invented marker'], weight: 1 } },
    policyValues: { auto_classify_threshold: 70, trust_patterns: false, trust_rag: false, trust_history: false, preset_weight: 1, pattern_weight: 0, rag_weight: 0, history_weight: 0 } });
});
beforeEach(() => { jest.spyOn(classificationService, 'routeToArr').mockResolvedValue({ attempted: true, routed: true }); });

const classify = async payload => (await db.query('SELECT * FROM classification_history WHERE id = $1',
  [(await classificationService.classify(payload)).classification_id])).rows[0];

test.each([['New 4K Movie Request', '4k'], ['Movie Request Approved', 'standard'], ['New Movie Issue Reported', 'unknown'], [undefined, 'unknown']])(
  'a request with the event "%s" is saved as %s, and stays so when it runs again', async (event, quality) => {
    const saved = await classify({ ...toRequestBody(titles[nextTitle++]), keywords: ['invented marker'], ...(event && { event }) });
    expect(saved.metadata.request).toEqual({ quality });
    const again = await classify(buildRetryPayload(saved, saved.metadata, null));
    expect(again.id).not.toBe(saved.id);
    expect(again.metadata.request).toEqual({ quality });
  });
