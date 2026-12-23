/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeAll, expect, jest, test } from '@jest/globals';
import { yieldEventLoop } from '../../utils/yieldEventLoop.mjs';
import { decodeInventoryDescriptionVectorRows, decodeInventoryDescriptionVectorBatches } from '../../services/inventoryDescriptionVectorDecoding.mjs';
import { fingerprintAutomaticSourcePairInputs, fingerprintSourcePairEvidence } from '../../services/automaticSourcePairComputation.mjs';
import { createProgressingSourcePairEvaluation } from '../../services/sourcePairWindowProgression.mjs';
import { sourcePairWindowFixture, completedWindowReport } from '../fixtures/sourcePairWindowFixture.mjs';

let fixture;
beforeAll(async () => { fixture = await sourcePairWindowFixture(); });
const deadline = () => new DOMException('deadline', 'TimeoutError');
const vectorRows = count => Array.from({ length: count }, (_, index) => ({
  description_hash: index.toString(16).padStart(64, '0'), embedding: `[${index + 1},0.25]` }));

/** Count complete event-loop turns taken while the work runs. */
async function countTurns(work) {
  let turns = 0, running = true;
  const tick = () => { if (running) { turns++; setImmediate(tick); } };
  setImmediate(tick);
  try { return { value: await work(), turns }; } finally { running = false; }
}

test('yielding keeps the abort reason, so a deadline is not reported as a generic stop', async () => {
  await expect(yieldEventLoop()).resolves.toBeUndefined();
  await expect(yieldEventLoop(AbortSignal.abort(deadline()))).rejects.toMatchObject({ name: 'TimeoutError' });
  const controller = new AbortController();
  setImmediate(() => controller.abort(deadline()));
  await expect(yieldEventLoop(controller.signal)).rejects.toMatchObject({ name: 'TimeoutError' });
});

test.each([0, 1, 256, 257, 600])('batched decoding of %i rows returns the same map and lets other work run', async count => {
  const rows = vectorRows(count), identity = { dimensions: 2 };
  const { value, turns } = await countTurns(() => decodeInventoryDescriptionVectorBatches(rows, identity));
  expect([...value]).toEqual([...decodeInventoryDescriptionVectorRows(rows, identity)]);
  expect(turns).toBeGreaterThanOrEqual(Math.ceil(count / 256));
});

test('batched decoding rejects a malformed later row and stops between batches on abort', async () => {
  const rows = vectorRows(600);
  rows[599].embedding = '[1,null]';
  await expect(decodeInventoryDescriptionVectorBatches(rows, { dimensions: 2 })).rejects.toMatchObject({ code: 'INVALID_EMBEDDING' });
  const controller = new AbortController(), read = jest.fn(() => '[1,2]');
  const watched = vectorRows(600).map(({ description_hash }) => ({ description_hash, get embedding() { return read(); } }));
  read.mockImplementationOnce(() => { controller.abort(deadline()); return '[1,2]'; });
  await expect(decodeInventoryDescriptionVectorBatches(watched, { dimensions: 2 }, { signal: controller.signal }))
    .rejects.toMatchObject({ name: 'TimeoutError' });
  expect(read).toHaveBeenCalledTimes(256);
});

test.each([['input', fingerprintAutomaticSourcePairInputs], ['evidence', fingerprintSourcePairEvidence]])(
  'the %s fingerprint tracks exact vector values, membership and assignment, never order', (_name, fingerprint) => {
    const [a, b] = [...fixture.snapshot.inputs.source.vectors.keys()];
    const read = change => {
      const snapshot = structuredClone(fixture.snapshot), { vectors } = snapshot.inputs.source;
      vectors.set(a, [1, 0.25]).set(b, [0.25, 1]);
      snapshot.inputs.source.vectors = change?.(vectors) ?? vectors;
      return fingerprint(snapshot, fixture.result);
    };
    const original = read();
    expect(read()).toBe(original);
    expect(read(vectors => new Map([...vectors].reverse()))).toBe(original);
    expect(read(vectors => vectors.set(a, [1 + 2 ** -40, 0.25]))).not.toBe(original);
    expect(read(vectors => vectors.set(a, [0.25, 1]).set(b, [1, 0.25]))).not.toBe(original);
    expect(read(vectors => { vectors.delete(a); })).not.toBe(original);
  });

function progression(controller) {
  const snapshot = { ...structuredClone(fixture.snapshot), sweepCursor: { revision: 0, selectionOffset: 0, evidenceRevision: null } };
  const result = { ...fixture.result, report: completedWindowReport(fixture.result.report) };
  const repository = { collectQuality: jest.fn(), readSnapshot: jest.fn(async () => structuredClone(snapshot)) };
  const evaluate = jest.fn(async () => result);
  return { repository, evaluate, run: () => createProgressingSourcePairEvaluation({ repository, evaluate })(snapshot, null, controller.signal) };
}

test('a stop that arrives during preparation is seen before the evaluation thread starts', async () => {
  const controller = new AbortController(), { repository, evaluate, run } = progression(controller);
  repository.collectQuality.mockImplementation(async () => { setImmediate(() => controller.abort(deadline())); });
  await expect(run()).rejects.toMatchObject({ name: 'TimeoutError' });
  expect(evaluate).not.toHaveBeenCalled();
});

test('a stop that arrives during the final re-check cannot publish an advance', async () => {
  const controller = new AbortController(), { repository, evaluate, run } = progression(controller);
  const readSnapshot = repository.readSnapshot.getMockImplementation();
  repository.readSnapshot.mockImplementation(async () => { setImmediate(() => controller.abort(deadline())); return readSnapshot(); });
  await expect(run()).rejects.toMatchObject({ name: 'TimeoutError' });
  expect(evaluate).toHaveBeenCalledTimes(1);
});