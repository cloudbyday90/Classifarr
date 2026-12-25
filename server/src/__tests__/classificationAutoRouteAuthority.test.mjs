/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 */

import { ClassificationService } from '../services/classificationServiceCore.mjs';
import { evaluateClassificationRouteSafety } from '../services/classificationRouteSafetyGate.mjs';
import { issueRememberedPlacementReceipt } from '../services/rememberedPlacementReceipt.mjs';

describe('ClassificationService auto-route authority boundary', () => {
  test('blocks automatic routing for an AI-derived candidate', () => {
    const decision = ClassificationService.prototype.buildAutoRouteDecision({
      result: {
        library: { id: 1, name: 'Movies' },
        confidence: 99,
        method: 'ai_analysis',
        ai_authority: {
          sideEffects: { canRoute: false },
        },
      },
      policyAutoThreshold: 85,
    });

    expect(decision).toEqual({
      shouldRoute: false,
      reason: 'ai_authority_advisory',
    });
  });

  test('fails closed when an AI-derived candidate loses authority metadata', () => {
    const decision = ClassificationService.prototype.buildAutoRouteDecision({
      result: {
        library: { id: 1, name: 'Movies' },
        confidence: 99,
        method: 'ai_verified',
      },
      policyAutoThreshold: 85,
    });

    expect(decision).toEqual({
      shouldRoute: false,
      reason: 'ai_authority_advisory',
    });
  });

  test('preserves deterministic native policy routing', () => {
    const decision = ClassificationService.prototype.buildAutoRouteDecision({
      result: {
        library: { id: 1, name: 'Movies' },
        confidence: 99,
        method: 'policy_auto',
        policyResult: {
          action: 'auto_classify',
          library: { library_id: 1 },
        },
      },
      policyAutoThreshold: 85,
    });

    expect(decision).toEqual({
      shouldRoute: true,
      reason: 'policy_auto',
    });
  });

  test('blocks an AI authority result that is mislabeled as policy_auto', () => {
    const decision = ClassificationService.prototype.buildAutoRouteDecision({
      result: {
        library: { id: 1, name: 'Movies' },
        confidence: 99,
        method: 'policy_auto',
        policyResult: {
          action: 'auto_classify',
          library: { library_id: 1 },
        },
        ai_authority: {
          sideEffects: { canRoute: false },
        },
      },
      policyAutoThreshold: 85,
    });

    expect(decision).toEqual({
      shouldRoute: false,
      reason: 'ai_authority_advisory',
    });
  });

  test('blocks a policy_auto label without a current matching policy decision', () => {
    const decision = ClassificationService.prototype.buildAutoRouteDecision({
      result: {
        library: { id: 1, name: 'Movies' },
        confidence: 99,
        method: 'policy_auto',
      },
      policyAutoThreshold: 85,
    });

    expect(decision).toEqual({
      shouldRoute: false,
      reason: 'invalid_policy_auto_provenance',
    });
  });

  test('blocks a high-confidence policy candidate while provider recovery is pending review', () => {
    const decision = ClassificationService.prototype.buildAutoRouteDecision({
      result: {
        library: { id: 1, name: 'Movies' },
        confidence: 99,
        method: 'signal_calculation',
        policyResult: {
          ranked: [{ library_id: 1, auto_classify_threshold: 85 }],
        },
        provider_recovery: {
          version: 'provider_recovery.v1',
          mode: 'review_required',
        },
      },
      policyAutoThreshold: 85,
    });

    expect(decision).toEqual({
      shouldRoute: false,
      reason: 'provider_recovery_required',
    });
  });

  test('blocks generic-confidence routing when the current policy requires selection', () => {
    const decision = ClassificationService.prototype.buildAutoRouteDecision({
      result: {
        library: { id: 1, name: 'Movies' },
        confidence: 99,
        method: 'signal_calculation',
        policyResult: {
          action: 'prompt_select',
          ranked: [{
            library_id: 1,
            score: 90,
            auto_classify_threshold: 85,
          }],
        },
      },
      policyAutoThreshold: 85,
    });

    expect(decision).toEqual({
      shouldRoute: false,
      reason: 'policy_review_required',
    });
  });
});

describe('titles an operator already placed', () => {
  const metadata = { title: 'Invented Title', tmdb_id: 4101, media_type: 'tv' };
  const placed = (method = 'exact_match', overrides = {}) => ({
    library: { id: 7, name: 'Invented Library' }, confidence: 100, method, ...overrides,
  });
  const remembered = (method, overrides) => issueRememberedPlacementReceipt(placed(method, overrides), metadata);
  const decide = (result, options = {}) =>
    ClassificationService.prototype.buildAutoRouteDecision({ result, metadata, ...options });

  test.each(['exact_match', 'manual_correction'])('sends a proven %s to its library', method => {
    const result = remembered(method);

    expect(decide(result)).toEqual({ shouldRoute: true, reason: 'remembered_placement' });
    expect(evaluateClassificationRouteSafety({ result }).automatic_route_allowed).toBe(true);
  });

  test.each([
    ['a method label alone', () => placed()],
    ['a saved copy', () => JSON.parse(JSON.stringify(remembered()))],
    ['a changed destination', () => ({ ...remembered(), library: { id: 8, name: 'Other' } })],
    ['a changed method', () => ({ ...remembered(), method: 'manual_correction' })],
    ['a changed confidence', () => ({ ...remembered(), confidence: 71 })],
  ])('does not send on %s', (_name, build) => {
    const result = build();

    expect(decide(result)).toEqual({ shouldRoute: false, reason: 'remembered_placement_unverified' });
    expect(evaluateClassificationRouteSafety({ result }).primary_gate.id).toBe('remembered_placement_provenance_required');
  });

  test('does not send a receipt issued for a different title', () => {
    const result = remembered();

    for (const other of [{ ...metadata, tmdb_id: 4102 }, { ...metadata, media_type: 'movie' }, undefined]) {
      expect(ClassificationService.prototype.buildAutoRouteDecision({ result, metadata: other }))
        .toEqual({ shouldRoute: false, reason: 'remembered_placement_unverified' });
    }
  });

  test('keeps every other stop in front of a remembered placement', () => {
    const recovery = { provider_recovery: { version: 'provider_recovery.v1', mode: 'review_required' } };
    const advisory = { ai_authority: { sideEffects: { canRoute: false } } };

    expect(decide(remembered(), { requireAllConfirmations: true }))
      .toEqual({ shouldRoute: false, reason: 'confirmation_required' });
    expect(decide({ ...remembered(), ...recovery })).toEqual({ shouldRoute: false, reason: 'provider_recovery_required' });
    expect(decide({ ...remembered(), ...advisory })).toEqual({ shouldRoute: false, reason: 'ai_authority_advisory' });
    expect(decide({ ...remembered(), needs_clarification: true })).toEqual({ shouldRoute: false, reason: 'not_final' });
    expect(decide({ ...remembered(), needs_retry: true })).toEqual({ shouldRoute: false, reason: 'not_final' });
    expect(decide({ ...remembered(), library: null })).toEqual({ shouldRoute: false, reason: 'no_library' });
    for (const extra of [recovery, advisory, { needs_clarification: true }]) {
      expect(evaluateClassificationRouteSafety({ result: { ...remembered(), ...extra } }).automatic_route_allowed).toBe(false);
    }
  });

  test('holds a remembered placement only because of the ask-first setting', () => {
    const safety = evaluateClassificationRouteSafety({ result: remembered(), requireAllConfirmations: true });

    expect(safety.blocking_gates.map(gate => gate.id)).toEqual(['administrative_confirmation_required']);
  });

  test.each(['existing_media', 'source_library'])('says a %s title is already in the library', method => {
    for (const requireAllConfirmations of [false, true]) {
      for (const result of [placed(method), placed(method, { library: undefined })]) {
        expect(decide(result, { requireAllConfirmations })).toEqual({ shouldRoute: false, reason: 'already_in_library' });
        expect(evaluateClassificationRouteSafety({ result, requireAllConfirmations }).blocking_gates.map(gate => gate.id))
          .toEqual(['already_in_library']);
      }
    }
  });
});
