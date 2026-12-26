/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';
import { createNamedMockModule } from '../helpers/mockFactory.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createNamedMockModule('pool', { query: jest.fn(async () => ({ rows: [] })) }));
const { checkLibraryRules } = await import('../../services/libraryRulesCheck.mjs');
const { policyEngine } = await import('../../services/policyEngine.mjs');

const TITLE = { title: 'Invented title', media_type: 'movie', certification: 'R', original_language: 'en', genres: ['Drama'] };
const policy = (libraryId, signals) => ({ id: libraryId * 10, name: `Policy ${libraryId}`, library_id: libraryId, library_media_type: 'movie', presets: [{ signals, weight: 1 }] });
const strict = values => ({ constraint_mode: 'strict', ...values });
const check = (policies, title = TITLE) => checkLibraryRules(title, 2, { engine: { getActivePolicies: async () => policies,
  evaluatePolicy: (...given) => policyEngine.evaluatePolicy(...given) } });

describe('the rules of one library for a title that is known', () => {
  test.each([
    ['no policy', [], 'allowed'],
    ['an age rating that the library takes', [policy(2, { certifications: strict({ mode: 'max', max: 'R' }) })], 'allowed'],
    ['an age rating that it does not take', [policy(2, { certifications: strict({ mode: 'max', max: 'PG' }) })], 'excluded'],
    ['no limits', [policy(2, {})], 'allowed'],
    ['a limit that the title keeps', [policy(2, { language: strict({ require_any: ['en'] }) })], 'allowed'],
    ['a limit that the title breaks', [policy(2, { language: strict({ require_any: ['fr'] }) })], 'excluded'],
    ['a limit of another library', [policy(1, { language: strict({ require_any: ['fr'] }) }), policy(2, {})], 'allowed'],
  ])('%s', async (_name, policies, expected) => { expect(await check(policies)).toBe(expected); });

  test('a limit about something that the title does not say', async () => {
    expect(await check([policy(2, { certifications: strict({ mode: 'max', max: 'R' }) })], { ...TITLE, certification: null })).toBe('not_checked');
  });

  test('policies that can\'t be read, or can\'t be evaluated', async () => {
    await expect(checkLibraryRules(TITLE, 2, { engine: { getActivePolicies: async () => { throw new Error('connection lost'); } } })).rejects.toThrow('connection lost');
    expect(await checkLibraryRules(TITLE, 2, { engine: { getActivePolicies: async () => [policy(2, {})], evaluatePolicy: async () => ({ score: 0 }) } })).toBe('not_checked');
  });
});
