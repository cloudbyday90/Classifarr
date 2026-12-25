/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, test } from '@jest/globals';
import { CLASSIFICATION_METHODS } from '../constants/classificationMethods.mjs';
import { CLASSIFIER_CAPTURE_METHODS, NON_CLASSIFIER_CAPTURE_METHODS } from '../services/classificationCandidateCapture.mjs';
import { ALREADY_PLACED_METHODS, REMEMBERED_PLACEMENT_METHODS } from '../services/rememberedPlacementReceipt.mjs';

const values = CLASSIFICATION_METHODS.map(method => method.value);

test('names every method a saved classification can carry, once, with its own label', () => {
  expect([...values].sort()).toEqual(
    [...CLASSIFIER_CAPTURE_METHODS, ...NON_CLASSIFIER_CAPTURE_METHODS].sort());
  expect(new Set(values).size).toBe(values.length);
  expect(new Set(CLASSIFICATION_METHODS.map(method => method.label)).size).toBe(values.length);
});

test('treats the methods this server routes on as current', () => {
  const produced = CLASSIFICATION_METHODS.filter(method => method.produced).map(method => method.value);
  expect(produced).toEqual(expect.arrayContaining([
    ...REMEMBERED_PLACEMENT_METHODS, ...ALREADY_PLACED_METHODS, 'policy_auto', 'policy_candidate_adjudication',
  ]));
});
