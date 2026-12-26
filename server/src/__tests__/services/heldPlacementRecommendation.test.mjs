/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { evaluateClassificationRouteSafety } from '../../services/classificationRouteSafetyGate.mjs';
import { createContentsEvaluationCollector } from '../../services/libraryContentsCandidates.mjs';
import { contentsRecord, savedDecision } from '../fixtures/placementQuestion.mjs';
import { QUESTIONS_BEFORE_HELD_RECOMMENDATION } from '../fixtures/questionsBeforeHeldRecommendation.mjs';
import { createNamedMockModule } from '../helpers/mockFactory.mjs';

const database = { query: jest.fn() };
const deliver = jest.fn(async () => ({ sent: true }));
jest.unstable_mockModule('../../config/database.mjs', () => createNamedMockModule('pool', database));
jest.unstable_mockModule('../../services/discordDelivery.mjs', () => ({ discordDelivery: { send: deliver } }));

const { buildHeldRecommendation, readHeldRecommendation, recommendHeldLibrary, recommendUnconfirmedLibrary } =
  await import('../../services/heldPlacementRecommendation.mjs');
const { buildPlacementQuestionReason } = await import('../../services/placementQuestionContents.mjs');
const { buildPolicyRuntimeQuestionAnswerContract } = await import('../../services/policyRuntimeQuestionAnswerContract.mjs');
const { sendPendingDecisionNotification } = await import('../../services/discordPendingNotification.mjs');

const RECOMMENDED_HOLDS = ['library_paused', 'confirmation_required', 'placement_pause_unknown', 'automatic_threshold_unknown', 'below_automatic_threshold'];
const OTHER_HOLDS = ['destination_unavailable', 'provider_recovery_required', 'low_confidence', 'threshold_not_met',
  'policy_review_required', 'not_final', '', null, undefined];
const LIBRARY_NAMES = new Map([1, 2, 3].map(id => [id, `Invented Shelf ${id}`]));
const { paused_with_a_clear_score: scored, paused_without_a_score: unscored } = QUESTIONS_BEFORE_HELD_RECOMMENDATION;

const contractOf = row => buildPolicyRuntimeQuestionAnswerContract({ classification: row, question: row.policy_question });
/** The same question with the library that the title was held for. */
const withMarker = ({ row }, libraryId, { holdReason = 'library_paused', ...change } = {}) => ({ ...row, ...change, metadata: {
  classification_details: { ...row.metadata.classification_details, held_recommendation: { version: 1, libraryId, holdReason } } } });
/** The message for a question. The decision in memory does not have what was saved after it. */
async function announce(row) {
  const { held_recommendation: held = null, contents_decision: contentsDecision, routing, destination_decision: decision, ...decided } = row.metadata.classification_details;
  database.query.mockImplementation(async sql => ({ rows: sql.includes('discord_message_id')
    ? [{ discord_message_id: null, routing, destination_decision: decision, held_recommendation: held, contents_decision: contentsDecision }]
    : [...LIBRARY_NAMES].map(([id, name]) => ({ id, name })) }));
  await sendPendingDecisionNotification({ ...row.metadata, title: row.title, year: row.year, media_type: row.media_type, tmdb_id: row.tmdb_id,
    classification_details: decided }, { ...row, classification_id: row.id },
  { client: { channels: { fetch: async () => ({}) } }, channelId: 'invented', config: { enabled: true }, warnFn: message => { throw new Error(message.category); } });
  const { payload } = deliver.mock.calls.at(-1)[0];
  const fields = payload.embeds[0].toJSON().fields;
  return { buttons: payload.components.flatMap(list => list.toJSON().components).map(({ custom_id, label, style }) => ({ custom_id, label, style })),
    fields: ['Reason', 'Question'].map(name => fields.find(field => field.name === name).value) };
}

beforeEach(() => { database.query.mockReset(); deliver.mockClear(); });

describe('a question from before held titles had a recommendation', () => {
  test.each(Object.entries(QUESTIONS_BEFORE_HELD_RECOMMENDATION))('keeps its fingerprint in the app and on Discord: %s', async (_name, before) => {
    const { fingerprint, recommendation } = contractOf(before.row);
    expect(fingerprint).toBe(before.fingerprint);
    expect(JSON.stringify(recommendation)).toBe(JSON.stringify(before.recommendation));
    expect(contractOf({ ...before.row, metadata: JSON.stringify(before.row.metadata) }).fingerprint).toBe(before.fingerprint);
    const { buttons, fields } = await announce(before.row);
    expect(buttons).toEqual(before.buttons);
    expect(fields).toEqual(before.fields);
  });

  test('also when a title was saved without a library to recommend', () => {
    const row = structuredClone(unscored.row);
    row.metadata.classification_details.held_recommendation = null;
    expect(contractOf(row).fingerprint).toBe(unscored.fingerprint);
  });
});

describe('a question that a rule for two libraries has a choice for', () => {
  const decided = change => ({ contents_decision: savedDecision({ basis: 'tie_rule', reason: 'not_separable', libraryId: 2, otherLibraryId: 1, ...change }) });

  test.each([null, 'no_tvdb_id', 'rule_not_checked'])('suggests that library (%s)', (detail) => {
    expect(readHeldRecommendation(decided({ detail }))).toEqual({ version: 1, libraryId: 2, holdReason: 'library_tie_rule',
      sentence: 'Your rule for two libraries that hold the same kind of titles chooses this one.' });
  });

  test.each([{ detail: 'quality_unknown' }, { detail: 'ruled_library_excluded' }, { detail: 'tie_rules_not_read' }, { action: 'place_from_contents' }, { action: 'keep_policy' },
    { basis: 'contents_weak' }, { libraryId: null }])('suggests none for %j', (change) => { expect(readHeldRecommendation(decided(change))).toBeNull(); });

  test('says nothing against what was saved for a held title', () => {
    const held = (holdReason, libraryId) => readHeldRecommendation({ ...decided(), held_recommendation: { version: 1, libraryId, holdReason } });
    expect(held('hard_limit_unreadable', null)).toMatchObject({ libraryId: null, holdReason: 'hard_limit_unreadable' });
    expect(held('library_paused', 3)).toMatchObject({ libraryId: 3, holdReason: 'library_paused' });
    expect(readHeldRecommendation({ ...decided(), held_recommendation: null })).toMatchObject({ libraryId: 2 });
  });

  test('has the same fingerprint on Discord, whose message goes out with less than what was saved', async () => {
    const row = { ...unscored.row, metadata: { classification_details: { ...unscored.row.metadata.classification_details, ...decided() } } };
    const { fingerprint, recommendation } = contractOf(row);
    expect(recommendation).toMatchObject({ leading_destination: { library_id: 2 }, why_not_automatic: { reason_id: 'library_tie_rule' } });
    const { buttons, fields } = await announce(row);
    expect(buttons.map(({ custom_id: id }) => id.split('_').at(-1))).toEqual(buttons.map(() => fingerprint));
    expect(fields[1]).toMatch(/^Your rule chooses .+\. Confirm it or choose a different destination\.$/);
  });
});

describe('what is saved for a held title', () => {
  test.each(RECOMMENDED_HOLDS)('the chosen library after %s', holdReason => {
    const marker = buildHeldRecommendation({ holdReason, libraryId: 3 });
    expect(marker).toEqual({ version: 1, libraryId: 3, holdReason });
    const { sentence, ...read } = readHeldRecommendation({ held_recommendation: marker });
    expect(read).toEqual(marker);
    expect(sentence).toMatch(/^[A-Z].{20,100}\.$/);
    expect(sentence).not.toMatch(/_/);
  });

  test.each(OTHER_HOLDS)('nothing after %p', holdReason => {
    expect(buildHeldRecommendation({ holdReason, libraryId: 3 })).toBeNull();
  });

  test('that no library may be recommended after a limit that could not be read', () => {
    const marker = { version: 1, libraryId: null, holdReason: 'hard_limit_unreadable' };
    expect(buildHeldRecommendation({ holdReason: 'hard_limit_unreadable', libraryId: 3 })).toEqual(marker);
    expect(readHeldRecommendation({ held_recommendation: { ...marker, libraryId: 3 } })).toMatchObject(marker);
  });

  test.each([null, undefined, 0, -1, 1.5, '', 'three', 2147483648])('nothing without a library that can exist: %p', libraryId => {
    expect(buildHeldRecommendation({ holdReason: 'library_paused', libraryId })).toBeNull();
  });

  test.each([undefined, null, 'text', [], {}, { version: 2, libraryId: 3, holdReason: 'library_paused' },
    { version: 1, libraryId: 3, holdReason: 'destination_unavailable' }, { version: 1, libraryId: 3 }, { version: 1, holdReason: 'library_paused' }])(
    'and nothing is read from %j', saved => {
      expect(readHeldRecommendation({ held_recommendation: saved })).toBeNull();
      expect(readHeldRecommendation(undefined)).toBeNull();
    });
});

describe('a title that waits only because every placement is asked', () => {
  const library = { id: 3, name: 'Invented Shelf 3' };
  const accepted = { method: 'policy_auto', confidence: 90, library, policyResult: { action: 'auto_classify', library: { library_id: 3 } } };
  const asked = result => ({ ...result, needs_clarification: true, route_safety: evaluateClassificationRouteSafety({ result, requireAllConfirmations: true }) });
  const expected = { version: 1, libraryId: 3, holdReason: 'confirmation_required' };

  test('has the chosen library, before and after it is saved', () => {
    expect(recommendUnconfirmedLibrary(asked(accepted), {})).toEqual(expected);
    expect(recommendHeldLibrary({ holdReason: 'confirmation_required', result: asked(accepted), metadata: {} })).toEqual(expected);
  });

  test.each([
    ['its confidence is too low anyway', { ...accepted, confidence: 40 }],
    ['the policy asks for a choice', { ...accepted, method: 'signal_calculation', policyResult: { action: 'prompt_select', library: { library_id: 3 } } }],
    ['only a model suggests the library', { ...accepted, method: 'ai_fallback' }],
    ['no library was chosen', { ...accepted, library: null }],
  ])('has none when %s', (_name, result) => {
    expect(recommendUnconfirmedLibrary(asked(result), {})).toBeNull();
    expect(recommendHeldLibrary({ holdReason: 'confirmation_required', result: asked(result), metadata: {} })).toBeNull();
  });

  test('has none when the safety check did not run, or the title is tried again', () => {
    expect(recommendUnconfirmedLibrary({ ...accepted, needs_clarification: true }, {})).toBeNull();
    expect(recommendUnconfirmedLibrary({ ...asked(accepted), needs_retry: true }, {})).toBeNull();
  });

  test('has none before saving when nothing asks yet', () => {
    expect(recommendUnconfirmedLibrary({ ...asked(accepted), needs_clarification: false }, {})).toBeNull();
  });

  test('has none when a library was left out for a limit that could not be read', () => {
    const withUnknownLimits = (count) => {
      const collector = createContentsEvaluationCollector({});
      collector.record({ id: 9, library_id: 9 }, { candidate_diagnostics: { policy_constraints: { failed: false, unknown_count: count } }, native_intent_runtime: {} });
      return asked({ ...accepted, policyResult: collector.attachTo({ ...accepted.policyResult }) });
    };
    expect(recommendUnconfirmedLibrary(withUnknownLimits(0), {})).toEqual(expected);
    expect(recommendUnconfirmedLibrary(withUnknownLimits(1), {})).toBeNull();
  });
});

describe('the recommendation for a held title', () => {
  test.each(RECOMMENDED_HOLDS)('names the chosen library after %s, without a score', holdReason => {
    const { recommendation } = contractOf(withMarker(unscored, 3, { holdReason }));
    const { sentence } = readHeldRecommendation({ held_recommendation: { version: 1, libraryId: 3, holdReason } });
    expect(recommendation).toEqual({
      version: unscored.recommendation.version, source: 'held_placement', status_id: 'leading_candidate_available',
      leading_destination: { library_id: 3, library_name: 'Invented Shelf 3' }, policy_destination: null, advisory_destination: null,
      why_not_automatic: { reason_id: holdReason, message: sentence }, alternative_candidate_count: 2 });
  });

  test('is also there when the library is the one that the policy scores lead with, as before', () => {
    expect(contractOf(withMarker(scored, 1)).fingerprint).toBe(scored.fingerprint);
  });

  test('names the chosen library and keeps the evidence for the one that the policy scores lead with', () => {
    expect(contractOf(withMarker(scored, 2)).recommendation).toMatchObject({ source: 'held_placement',
      leading_destination: { library_id: 2, library_name: 'Invented Shelf 2' }, policy_destination: { library_id: 1, evidence_score: 80 } });
  });

  test.each([
    ['the library is not offered', () => withMarker(unscored, 4)],
    ['the question is out of date, as after a library was switched off', () => withMarker(unscored, 3, { policy_question_stale: true })],
    ['this version does not know the hold', () => withMarker(unscored, 3, { holdReason: 'destination_unavailable' })],
  ])('is missing when %s', (_name, change) => {
    expect(contractOf(change()).recommendation).toEqual(unscored.recommendation);
  });

  test('is missing after a limit that could not be read, also when one library has the best score', async () => {
    const row = withMarker(scored, null, { holdReason: 'hard_limit_unreadable' });
    for (const stale of [false, true]) {
      const { recommendation } = contractOf({ ...row, policy_question_stale: stale });
      expect(recommendation).toEqual({ ...scored.recommendation, status_id: 'manual_destination_selection_required', leading_destination: null,
        why_not_automatic: { reason_id: 'hard_limit_unreadable', message: expect.stringMatching(/^A library was left out/) }, alternative_candidate_count: 3 });
    }
    const { buttons, fields } = await announce(row);
    expect(buttons.map(({ custom_id: button, style }) => [button, style])).toEqual([1, 2, 3].map(id => [`ai_answer_1_c_${id}_${contractOf(row).fingerprint}`, 2]));
    expect(fields[1]).toBe('Choose a destination for this item.');
  });

  test('is the same on Discord, with the same fingerprint and a green button', async () => {
    const row = withMarker(unscored, 3);
    const { buttons, fields } = await announce(row);
    const { fingerprint } = contractOf(row);
    expect(fingerprint).not.toBe(unscored.fingerprint);
    expect(buttons).toEqual([3, 1, 2].map(id => ({ custom_id: `ai_answer_2_c_${id}_${fingerprint}`, label: `Resolve in Invented Shelf ${id}`, style: id === 3 ? 3 : 2 })));
    expect(fields).toEqual(['Automatic placement into Invented Shelf 3 is paused, so Classifarr is asking.',
      'Classifarr was going to place this in Invented Shelf 3. Confirm it or choose a different destination.']);
  });
});

describe('the reason for the question', () => {
  const reasonOf = (row, contents = null) => buildPlacementQuestionReason({ classification: row, answerContract: contractOf(row), contents, libraryNames: LIBRARY_NAMES });

  test('stays what held the title', () => {
    for (const [question, libraryId] of [[unscored, 3], [scored, 2]]) {
      expect(reasonOf(withMarker(question, libraryId)).reason).toBe('library_paused');
    }
    expect(reasonOf(withMarker(unscored, 3)).headline).toBe(reasonOf(unscored.row).headline);
  });

  test('names the held library when the title was saved as waiting from the start', () => {
    const row = withMarker(unscored, 3);
    row.metadata.classification_details.destination_decision = { ...row.metadata.classification_details.destination_decision, status: 'awaiting_decision', libraryId: null };
    expect(reasonOf(row).headline).toContain('Invented Shelf 3');
  });

  test('does not say that there is too little to go on beside a recommendation', () => {
    const row = withMarker(unscored, 3, { holdReason: 'below_automatic_threshold' });
    row.metadata.classification_details.routing = 'below_automatic_threshold';
    expect(reasonOf(row).reason).toBe('not_strong_enough');
  });

  test('does not call the held library a result of current scoring', () => {
    expect(reasonOf(withMarker(unscored, 3), contentsRecord()).disagreement).toBeNull();
    const second = JSON.parse(JSON.stringify(contentsRecord({ shares: [60, 40] }))
      .replace(/"libraryId":([12])/g, (_match, id) => `"libraryId":${3 - Number(id)}`));
    expect(reasonOf(withMarker(scored, 2), second).disagreement)
      .toContain('Current scoring suggests Invented Shelf 1. Scoring from library contents suggests Invented Shelf 2');
  });
});
