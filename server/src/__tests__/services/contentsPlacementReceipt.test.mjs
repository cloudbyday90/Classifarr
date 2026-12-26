/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import { ClassificationService } from '../../services/classificationServiceCore.mjs';
import { CLASSIFICATION_ROUTE_SAFETY_GATE_IDS as GATES, evaluateClassificationRouteSafety } from '../../services/classificationRouteSafetyGate.mjs';
import { CLASSIFIER_CAPTURE_METHODS } from '../../services/classificationCandidateCapture.mjs';
import { CONTENTS_PLACEMENT_METHOD_IDS } from '../../services/contentsPlacementIds.mjs';
import { issueContentsPlacementReceipt, listUnreadableLimits, readContentsPlacementReceipt } from '../../services/contentsPlacementReceipt.mjs';
import { AUTOMATIC_METHODS } from '../../services/libraryContentsInventory.mjs';
import { libraryRow, policyTitle } from '../fixtures/placementCombination.mjs';

const METHODS = Object.values(CONTENTS_PLACEMENT_METHOD_IDS);
const route = (result, metadata, requireAllConfirmations = false) =>
  ClassificationService.prototype.buildAutoRouteDecision({ result, metadata, requireAllConfirmations });
const gatesOf = (result, options) => evaluateClassificationRouteSafety({ result, ...options }).blocking_gates.map(({ id }) => id);

/** A title that the policies would ask about, placed for what the libraries hold. */
function placedTitle(method, { excluded, farBehindLibraryIds, ...change } = {}) {
  const { metadata, result: { policyResult } } = policyTitle({ chosen: 2, method: 'signal_calculation', asks: true, excluded });
  const result = { policyResult, library: libraryRow(1), method, confidence: 96, needs_clarification: false, ...change };
  return { metadata, unproven: result, placed: issueContentsPlacementReceipt(result, metadata, { farBehindLibraryIds }) };
}

describe.each(METHODS)('a placement by %s', (method) => {
  test('is accepted with the proof that this very decision made it', () => {
    const { placed, metadata } = placedTitle(method);
    expect(route(placed, metadata)).toMatchObject({ shouldRoute: true });
    expect(evaluateClassificationRouteSafety({ result: placed })).toMatchObject({ automatic_route_allowed: true, blocking_gates: [] });
    // Results are copied on their way.
    expect(route({ ...placed, libraries: [] }, metadata)).toMatchObject({ shouldRoute: true });
  });

  test('is never accepted by its name alone', () => {
    const { unproven, placed, metadata } = placedTitle(method), other = placedTitle(method);
    const saved = JSON.parse(JSON.stringify(placed));
    for (const [result, title] of [[unproven, metadata], [saved, metadata], [{ ...saved, contents_decision: { action: 'place_from_contents' } }, metadata]]) {
      expect(route(result, title)).toEqual({ shouldRoute: false, reason: 'contents_placement_unverified' });
      expect(gatesOf(result)).toContain(GATES.CONTENTS_PLACEMENT_PROVENANCE_REQUIRED);
    }
    // The proof is for one title.
    expect(route(placed, other.metadata)).toEqual({ shouldRoute: false, reason: 'contents_placement_unverified' });
    expect(route(placed, { ...metadata })).toEqual({ shouldRoute: false, reason: 'contents_placement_unverified' });
    expect(route(placed)).toEqual({ shouldRoute: false, reason: 'contents_placement_unverified' });
  });

  test.each([
    ['another library', { library: libraryRow(2) }],
    ['no library ID', { library: { name: 'Invented Shelf 1' } }],
    ['another confidence', { confidence: 97 }],
    ['another method', { method: METHODS.find(id => id !== method) }],
  ])('loses its proof with %s', (_name, change) => {
    const { placed, metadata } = placedTitle(method), changed = { ...placed, ...change };
    expect(readContentsPlacementReceipt(changed, { metadata })).toBeNull();
    expect(route(changed, metadata).shouldRoute).toBe(false);
    expect(gatesOf(changed)).toContain(GATES.CONTENTS_PLACEMENT_PROVENANCE_REQUIRED);
  });

  test('still stops for everything that stops any placement', () => {
    const { placed, metadata } = placedTitle(method);
    for (const [change, reason, gate] of [
      [{ needs_retry: true }, 'not_final'], [{ needs_clarification: true }, 'not_final', GATES.CLARIFICATION_REQUESTED], [{ library: null }, 'no_library'],
      [{ provider_recovery: { version: 'provider_recovery.v1', mode: 'review_required' } }, 'provider_recovery_required', GATES.PROVIDER_RECOVERY_REVIEW_REQUIRED],
      [{ ai_authority: { sideEffects: { canRoute: false } } }, 'ai_authority_advisory', GATES.AI_ADVISORY_CANNOT_ROUTE],
    ]) {
      expect(route({ ...placed, ...change }, metadata)).toEqual({ shouldRoute: false, reason });
      if (gate) expect(gatesOf({ ...placed, ...change })).toContain(gate);
    }
    expect(route(placed, metadata, true)).toEqual({ shouldRoute: false, reason: 'confirmation_required' });
    expect(gatesOf(placed, { requireAllConfirmations: true })).toEqual([GATES.ADMINISTRATIVE_CONFIRMATION_REQUIRED]);
  });

  test('is an automatic placement for the pause, the review list and the examples', () => {
    expect(CLASSIFIER_CAPTURE_METHODS).toContain(method);
    expect(AUTOMATIC_METHODS).toContain(method);
  });
});

test('no proof is made for another method, or without a library or a title', () => {
  const { metadata, unproven } = placedTitle('library_contents');
  for (const [result, title] of [[{ ...unproven, method: 'policy_auto' }, metadata], [{ ...unproven, library: null }, metadata], [unproven, null]]) {
    const issued = issueContentsPlacementReceipt(result, title);
    expect(issued).toBe(result);
    expect(readContentsPlacementReceipt(issued)).toBeNull();
  }
  for (const nothing of [null, undefined, {}]) expect(readContentsPlacementReceipt(nothing)).toBeNull();
});

test('a library that was left out for a limit counts, unless the proof says that it is far behind', () => {
  const excluded = { 2: 'hard_limit_unknown', 3: 'hard_limit_unknown' };
  const { placed, unproven, metadata } = placedTitle('library_contents', { excluded, farBehindLibraryIds: [3] });
  expect(listUnreadableLimits(placed, metadata)).toEqual([2]);
  expect(listUnreadableLimits(unproven, metadata)).toEqual([2, 3]);
  expect(listUnreadableLimits({ ...placed, confidence: 90 }, metadata)).toEqual([2, 3]);
  expect(listUnreadableLimits({ method: 'exact_match' }, metadata)).toEqual([]);
});
