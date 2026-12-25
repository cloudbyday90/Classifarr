/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import { createLoggerModuleMock } from './helpers/mockFactory.mjs';

const { module: loggerModule, logger } = createLoggerModuleMock();
const db = { query: jest.fn() };
jest.unstable_mockModule('../utils/logger.mjs', () => loggerModule);
jest.unstable_mockModule('../config/database.mjs', () => db);

const { contentTypeAnalyzer, createContentTypeAnalyzer } = await import('../services/contentTypeAnalyzer.mjs');

const documentary = { genre_ids: [99], title: 'An Invented Title' };
const supportingOnly = { overview: 'A docuseries about lighthouses.' };
const stored = values => db.query.mockResolvedValue({ rows: Object.entries(values).map(([key, value]) => ({ key, value })) });

beforeEach(() => { jest.clearAllMocks(); stored({}); });

test('reports a category with the envelope callers rely on', async () => {
  expect(await contentTypeAnalyzer.analyze(documentary)).toEqual({
    analyzed: true, status: 'detected', definitionsVersion: 1,
    detections: [{ type: 'documentary', strength: 'strong', evidence: [{ kind: 'genre', value: 'documentary' }], suggestedLabels: ['documentary'] }],
    bestMatch: { type: 'documentary', strength: 'strong', confidence: 90, reasoning: ['genre: documentary'], suggestedLabels: ['documentary'] },
  });
  expect(await contentTypeAnalyzer.analyze({ genre_ids: [18] }))
    .toEqual({ analyzed: true, status: 'none', detections: [], bestMatch: null, definitionsVersion: 1 });
});

test('a disabled evaluation is not "nothing found", and library checks can still ask for one', async () => {
  stored({ content_analysis_enabled: 'false' });
  expect(await contentTypeAnalyzer.analyze(documentary)).toEqual({ analyzed: false, status: 'disabled' });
  expect(await contentTypeAnalyzer.analyze(documentary, { force: true })).toMatchObject({ analyzed: true, status: 'detected' });
});

test('settings that cannot be read give an error, never "nothing found"', async () => {
  db.query.mockRejectedValue(new Error('synthetic outage'));
  for (const options of [undefined, { force: true }]) {
    expect(await contentTypeAnalyzer.analyze(documentary, options)).toEqual({ analyzed: false, status: 'error', error: 'synthetic outage' });
  }
  expect(logger.error).toHaveBeenCalledWith('Content category evaluation failed', { error: 'synthetic outage' });
});

test('a failure while evaluating one item gives an error for that item only', async () => {
  const detect = jest.fn().mockImplementationOnce(() => { throw new Error('synthetic failure'); })
    .mockReturnValue({ status: 'none', detections: [], bestMatch: null, definitionsVersion: 1 });
  const evaluate = await createContentTypeAnalyzer({ detect }).forBatch();
  expect(evaluate(documentary)).toEqual({ analyzed: false, status: 'error', error: 'synthetic failure' });
  expect(evaluate(documentary)).toMatchObject({ analyzed: true, status: 'none' });
  expect(await contentTypeAnalyzer.analyze(null)).toMatchObject({ analyzed: false, status: 'error' });
});

test.each([
  [undefined, 'none'], ['75', 'none'], ['61', 'none'], ['100', 'none'], ['not a number', 'none'],
  ['60', 'detected'], ['0', 'detected'],
])('stored evidence level %s reports supporting evidence as: %s', async (value, status) => {
  stored(value === undefined ? {} : { content_analysis_min_confidence: value });
  expect(await contentTypeAnalyzer.analyze(supportingOnly)).toMatchObject({ analyzed: true, status });
  expect(await contentTypeAnalyzer.analyze(documentary)).toMatchObject({ status: 'detected' });
});

test('one batch reads the settings once, whatever its size', async () => {
  const evaluate = await contentTypeAnalyzer.forBatch({ force: true });
  for (let item = 0; item < 250; item++) evaluate(documentary);
  expect(db.query).toHaveBeenCalledTimes(1);
});
