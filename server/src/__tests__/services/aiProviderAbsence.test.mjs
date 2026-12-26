/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, jest, test } from '@jest/globals';
import { isAiProviderAbsent, isAiProviderConfigured } from '../../services/aiProviderAbsence.mjs';

const reading = rows => ({ query: jest.fn(async () => ({ rows })) });

test.each([
  ['nothing was ever saved', []],
  ['no provider was chosen', [{ primary_provider: 'none', ollama_fallback_enabled: false }]],
  ['the choice is empty', [{ primary_provider: null, ollama_fallback_enabled: null }]],
])('there is no AI when %s', async (_name, rows) => {
  expect(await isAiProviderAbsent(reading(rows))).toBe(true);
  expect(await isAiProviderConfigured(reading(rows))).toBe(false);
});

test.each([
  ...['ollama', 'openai', 'gemini', 'openrouter', 'litellm', 'custom', 'a later one'].map(name => [name, { primary_provider: name, ollama_fallback_enabled: false }]),
  ['only the Ollama fallback', { primary_provider: 'none', ollama_fallback_enabled: true }],
])('there is AI with %s', async (_name, row) => {
  expect(await isAiProviderAbsent(reading([row]))).toBe(false);
  expect(await isAiProviderConfigured(reading([row]))).toBe(true);
});

test('a configuration that cannot be read is neither "no AI" nor a provider', async () => {
  const database = { query: jest.fn(async () => { throw new Error('connection terminated'); }) };
  expect(await isAiProviderAbsent(database)).toBe(false);
  expect(await isAiProviderAbsent({ query: async () => undefined })).toBe(false);
  expect(await isAiProviderConfigured(database)).toBe(false);
  expect(await isAiProviderConfigured({ query: async () => undefined })).toBe(false);
});
