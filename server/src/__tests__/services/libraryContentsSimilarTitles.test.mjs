/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';
import { NEAREST_DESCRIPTIONS_SQL, createSimilarTitlesFinder } from '../../services/libraryContentsSimilarTitles.mjs';
import { createDescriptionVectorMemory } from '../../services/libraryContentsVectorMemory.mjs';
import { resolveLocalStudyEmbeddingConfig } from '../../services/localStudyEmbeddingClient.mjs';
import { hashDescription } from '../fixtures/libraryContentsDatabase.mjs';

const embeddingConfig = { rag_enabled: true, embedding_provider_mode: 'separate_ollama', embedding_ollama_host: 'localhost',
  embedding_ollama_port: 11434, embedding_ollama_model: 'invented-embed:latest' };
const identity = { provider: 'ollama', model: 'invented-embed:latest', digest: 'd'.repeat(64), dimensions: 2 };
const overview = 'A made-up request.';
const hashOf = name => hashDescription(`Made-up ${name}.`);
const entry = (key, libraryId = 1, description = key) => ({ key, libraryId, descriptionHash: description && hashOf(description) });

function setup({ entries = [], nearest = [], compared, config = embeddingConfig, stored = [], ...options } = {}) {
  const statements = [];
  const embedder = { provider: 'ollama', model: identity.model, close: jest.fn(), inspect: jest.fn(async () => ({ ...identity })),
    embedBatch: jest.fn(async () => [[1, 0]]), ...options.embedder };
  const createEmbedder = jest.fn(() => embedder);
  const vectorMemory = createDescriptionVectorMemory();
  const readDatabase = callback => callback({ query: async (sql, values) => {
    statements.push({ sql, values });
    if (sql !== NEAREST_DESCRIPTIONS_SQL) return { rows: stored };
    const known = nearest.filter(([name]) => values[4].includes(hashOf(name)));
    return { rows: known.map(([name, similarity]) => ({ hash: hashOf(name), similarity, compared: compared ?? values[4].length })) };
  } });
  return { statements, embedder, createEmbedder, vectorMemory, find: createSimilarTitlesFinder({ inventory: { entries }, embeddingConfig: config,
    readDatabase, vectorMemory, createEmbedder: options.createEmbedder ?? createEmbedder, signal: options.signal }) };
}

describe('the nearest titles', () => {
  test('are five different titles with every library that holds them', async () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f'];
    const { find } = setup({ entries: [...names.map(name => entry(name)), entry('a', 2), entry('a', 3, 'a-other')],
      nearest: [['a', 0.9], ['a-other', 0.85], ['b', 0.8], ['c', 0.7], ['d', 0.6], ['e', 0.5], ['f', 0.4]] });
    expect(await find({ overview, sameTitleKeys: [] })).toEqual({ status: 'available', reason: null, described: 7, compared: 7, items: [
      { libraryIds: [1, 2, 3], similarity: 0.9 }, { libraryIds: [1], similarity: 0.8 }, { libraryIds: [1], similarity: 0.7 },
      { libraryIds: [1], similarity: 0.6 }, { libraryIds: [1], similarity: 0.5 }] });
  });

  test('never include the title itself, a copy of it, or a title with the same description', async () => {
    const same = { ...entry('namesake', 2), descriptionHash: hashDescription(overview) };
    const { find, statements } = setup({ entries: [entry('itself'), entry('copy', 2), entry('sharing', 3, 'itself'), same, entry('other', 2)],
      nearest: [['itself', 1], ['copy', 0.99], ['other', 0.3]] });
    expect((await find({ overview, sameTitleKeys: ['itself', 'copy'] })).items).toEqual([{ libraryIds: [2], similarity: 0.3 }]);
    expect(statements.at(-1).values[4]).toEqual([hashOf('other')]);
  });

  test('keep a similarity within its range when the database rounds past it', async () => {
    const { find } = setup({ entries: [entry('a')], nearest: [['a', 1.0000001]] });
    expect((await find({ overview, sameTitleKeys: [] })).items).toEqual([{ libraryIds: [1], similarity: 1 }]);
  });
});

describe('what is missing, unusable or failed', () => {
  test.each([undefined, null, '', '   '])('a request without a description (%p) is missing it', async (text) => {
    const { find, statements } = setup({ entries: [entry('a')] });
    expect(await find({ overview: text, sameTitleKeys: [] })).toEqual({ status: 'missing', reason: 'no_description' });
    expect(statements).toEqual([]);
  });

  test.each([
    ['no settings', null],
    ['similarity switched off', { ...embeddingConfig, rag_enabled: false }],
    ['a remote provider', { rag_enabled: true, embedding_provider_mode: 'same', primary_provider: 'openai', embedding_model: 'remote' }],
    ['a model outside the local network', { ...embeddingConfig, embedding_ollama_host: 'embeddings.example.com' }],
  ])('an installation with %s has nothing to compare, and nobody is asked', async (_name, config) => {
    const { find, createEmbedder, statements } = setup({ entries: [entry('a')], config });
    expect(await find({ overview, sameTitleKeys: [] })).toEqual({ status: 'available', reason: 'no_local_model', items: [] });
    expect(createEmbedder).not.toHaveBeenCalled();
    expect(statements).toEqual([]);
  });

  test('libraries without descriptions have nothing to compare', async () => {
    const { find, createEmbedder } = setup({ entries: [entry('a', 1, null), entry('itself')] });
    expect(await find({ overview, sameTitleKeys: ['itself'] })).toEqual({ status: 'available', reason: 'no_described_titles', described: 0, compared: 0, items: [] });
    expect(createEmbedder).not.toHaveBeenCalled();
  });

  const refuse = () => { throw new Error('PRIVATE ADDRESS'); };
  test.each([
    ['cannot be opened', { createEmbedder: refuse }], ['cannot be inspected', { embedder: { inspect: refuse } }],
    ['does not answer', { embedder: { embedBatch: refuse } }], ['answers with an unusable vector', { embedder: { embedBatch: async () => [[1, NaN]] } }],
  ])('a local model that %s has failed, without its reason', async (_name, options) => {
    const { find } = setup({ entries: [entry('a')], ...options });
    const found = await find({ overview, sameTitleKeys: [] });
    expect(found).toEqual({ status: 'failed', reason: 'model_unavailable', described: 1 });
  });

  test('too few prepared descriptions is a failure, a few missing ones are not', async () => {
    const entries = Array.from({ length: 10 }, (_, index) => entry(`t${index}`));
    for (const [compared, expected] of [[8, { status: 'failed', reason: 'index_incomplete' }], [9, { status: 'available', reason: null }]]) {
      const { find } = setup({ entries, nearest: [['t0', 0.5]], compared });
      expect(await find({ overview, sameTitleKeys: [] })).toMatchObject({ ...expected, described: 10, compared });
    }
    expect(await setup({ entries }).find({ overview, sameTitleKeys: [] })).toMatchObject({ reason: 'index_incomplete', compared: 0 });
  });

  test('a stop and a database error end the run instead of becoming a result', async () => {
    const stopped = setup({ entries: [entry('a')], signal: AbortSignal.abort(new Error('stopped')), embedder: { inspect: refuse } });
    await expect(stopped.find({ overview, sameTitleKeys: [] })).rejects.toThrow('stopped');
    const { createEmbedder, vectorMemory } = setup();
    const find = createSimilarTitlesFinder({ inventory: { entries: [entry('a')] }, embeddingConfig, createEmbedder, vectorMemory,
      readDatabase: async () => { throw new Error('connection lost'); } });
    await expect(find({ overview, sameTitleKeys: [] })).rejects.toThrow('connection lost');
  });
});
describe("the request's own vector", () => {
  const nearest = [['a', 0.5]], entries = [entry('a')];

  test('is the one the live request had computed', async () => {
    const { find, vectorMemory, createEmbedder, statements } = setup({ entries, nearest });
    vectorMemory.remember(hashDescription(overview), { identity, vector: [0, 1], configKey: JSON.stringify(resolveLocalStudyEmbeddingConfig(embeddingConfig)) });
    expect((await find({ overview, sameTitleKeys: [] })).status).toBe('available');
    expect(createEmbedder).not.toHaveBeenCalled();
    expect(statements.at(-1).values.slice(1, 4)).toEqual([identity.model, identity.digest, 2]);
    expect(statements.at(-1).values[5]).toBe('[0,1]');
  });

  test('is read from the saved vectors before the model is asked', async () => {
    const { find, embedder } = setup({ entries, nearest, stored: [{ description_hash: hashDescription(overview), embedding: '[0,1]' }] });
    expect((await find({ overview, sameTitleKeys: [] })).status).toBe('available');
    expect(embedder.embedBatch).not.toHaveBeenCalled();
  });

  test('is asked for once otherwise, and nothing is written', async () => {
    const { find, embedder, statements } = setup({ entries, nearest });
    await find({ overview, sameTitleKeys: [] });
    expect(embedder.embedBatch).toHaveBeenCalledTimes(1);
    expect(embedder.close).toHaveBeenCalledTimes(1);
    expect(statements.every(({ sql }) => !/INSERT|UPDATE|DELETE/.test(sql))).toBe(true);
  });
});

test('remembered vectors are bounded and belong to one description and configuration', () => {
  const memory = createDescriptionVectorMemory({ maximum: 2 });
  const remember = hash => memory.remember(hash, { identity, vector: [1, 0], configKey: 'current' });
  ['a', 'b', 'a', 'c'].forEach(remember);
  expect(memory.recall('a', 'current')).toEqual({ identity, vector: [1, 0] });
  expect(memory.recall('b', 'current')).toBeNull();
  expect(memory.recall('c', 'changed')).toBeNull();
});
