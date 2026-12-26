/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

import { describe, expect, jest, test, beforeEach, afterEach } from '@jest/globals';
import { createNamedMockModule } from './helpers/mockFactory.mjs';
import { normalizePolicyRuntimeQuestion } from '../services/policyRuntimeQuestionNormalizer.mjs';
import { buildPolicyRuntimeQuestionAnswerContract, validatePolicyRuntimeQuestionAnswer } from '../services/policyRuntimeQuestionAnswerContract.mjs';
import { purposeMatchFixture } from './fixtures/purposeMatchEvidenceFixture.mjs';
import { currentPolicyReviewFixture } from './fixtures/currentPolicyReviewFixture.mjs';
import { adoptedSelectPolicyReviewFixture } from './fixtures/adoptedSelectPolicyReviewFixture.mjs';
import { automaticPolicyReviewFixture } from './fixtures/automaticPolicyReviewFixture.mjs';
import { evaluateClassificationRouteSafety, buildClassificationRouteSafetyProjection } from '../services/classificationRouteSafetyGate.mjs';
import { rememberSavedCurrentPolicyReview, publishCurrentPolicyReviewFrame, holdCurrentPolicyReviewFrame,
  projectCurrentPolicyReviewFrame } from '../services/currentPolicyReviewFrameLive.mjs';
import { ragRecheckAdviceFixture } from './fixtures/ragRecheckAdviceFixture.mjs';
import { runPolicyRecheckStage, runAiRerunStage } from '../services/classificationRagLoopStages.mjs';
import { enterAdoptedRagVerification } from '../services/adoptedRagVerification.mjs';
import { policyEngine } from '../services/policyEngine.mjs';
import { ragLoopResilienceManager } from '../services/ragLoopResilienceManager.mjs';
import { createCandidateBoundVerificationResult } from '../services/aiResponseParserResults.mjs';

afterEach(() => jest.restoreAllMocks());

const mockDb = {
  query: jest.fn(),
};

jest.unstable_mockModule('../config/database.mjs', () => createNamedMockModule('pool', mockDb));
const deliver = jest.fn(async ({ channel, payload }) => {
  const message = await channel.send(payload);
  return { sent: true, messageId: message.id };
});
jest.unstable_mockModule('../services/discordDelivery.mjs', () => ({ discordDelivery: { send: deliver } }));

const { createContentsEvaluationCollector } = await import('../services/libraryContentsCandidates.mjs');
const { buildPlacementQuestionReason } = await import('../services/placementQuestionContents.mjs');
const { sendPendingDecisionNotification } = await import('../services/discordPendingNotification.mjs');
const { sendConfidenceBasedNotification } = await import('../services/discordConfidenceNotification.mjs');
const { clarificationService } = await import('../services/clarificationService.mjs');
const { AIResponseParser } = await import('../services/aiResponseParser.mjs');
const { buildAiUnavailableResult } = await import('../services/classificationPathServiceShared.mjs');

function normalizedPolicyQuestion() {
  return normalizePolicyRuntimeQuestion({
    metadata: { media_type: 'movie' },
    libraries: [
      { id: 15, name: 'Movies', media_type: 'movie', is_active: true },
      { id: 14, name: 'Family', media_type: 'movie', is_active: true },
    ],
    policyResult: {
      ranked: [
        { library_id: 15, score: 80 },
        { library_id: 14, score: 75 },
      ],
    },
  });
}

describe('discordPendingNotification', () => {
  test.each([Number.MAX_SAFE_INTEGER, '9007199254740993'])(
    'legacy confidence clarification for %s gives guidance without decision controls', async id => {
      mockDb.query.mockResolvedValueOnce({ rows: [{ status: 'completed' }] });
      jest.spyOn(clarificationService, 'isRequireAllConfirmationsEnabled').mockResolvedValue(false);
      jest.spyOn(clarificationService, 'getTierFromPolicyThresholds').mockReturnValue({ tier: 'verify', action: 'verify_buttons' });
      const send = jest.fn().mockResolvedValue({ id: 'synthetic-message' });
      const standard = jest.fn();
      const result = { classification_id: id, confidence: 55, needs_clarification: true, method: 'ai_fallback',
        clarification: { question: 'Historical question', problem_summary: 'Uncertain', why_uncertain: 'Similar destinations',
          options: [{ label: 'Old option' }] },
        libraries: [{ id: 15, name: 'Movies' }, { id: 14, name: 'Family' }] };
      await sendConfidenceBasedNotification({ title: 'Legacy fixture', media_type: 'movie' }, result, {
        client: { channels: { fetch: async () => ({ send }) } }, channelId: 'synthetic-channel',
        config: { enabled: true, notify_on_classification: true }, warnFn: jest.fn(), sendClassificationNotification: standard,
      });
      expect(deliver).toHaveBeenLastCalledWith(expect.objectContaining({ classificationId: id,
        kind: 'confidence', clarificationStatus: 'awaiting_clarification' }));
      expect(send).toHaveBeenCalledTimes(1);
      const [payload] = send.mock.calls[0];
      expect(payload.components).toEqual([]);
      expect(payload.embeds[0].toJSON().description).toMatch(/Classifarr Command Center.*Retry Classification/);
      expect(standard).not.toHaveBeenCalled();
    },
  );
  test.each(['9007199254740993', '9223372036854775807'])('emits exact compact buttons for pending History ID %s', async id => {
    const send = jest.fn().mockResolvedValue({ id: 'synthetic-message' });
    await sendPendingDecisionNotification({ title: 'Large pending classification', media_type: 'movie' }, {
      classification_id: id, policy_question: normalizedPolicyQuestion(),
    }, { client: { channels: { fetch: async () => ({ send }) } },
      channelId: 'synthetic-channel', config: { enabled: true, notify_on_pending_items: true }, warnFn: jest.fn() });
    expect(send).toHaveBeenCalledTimes(1);
    const [row] = send.mock.calls[0][0].components;
    expect(row.toJSON().components).toMatchObject([15, 14].map(libraryId => ({
      custom_id: expect.stringMatching(new RegExp(`^ai_answer_${id}_c_${libraryId}_[A-Za-z0-9_-]{22}$`)),
    })));
    expect(mockDb.query).toHaveBeenCalledWith(expect.stringContaining('discord_message_id'), [id]);
  });
  test.each([Number.MAX_SAFE_INTEGER + 1, '9223372036854775808'])('refuses invalid pending History ID %s before lookup', async id => {
    mockDb.query.mockClear();
    const fetch = jest.fn();
    expect(await sendPendingDecisionNotification({}, { classification_id: id }, {
      client: { channels: { fetch } }, config: { enabled: true },
    })).toEqual({ sent: false, reason: 'missing_classification_id' });
    expect(mockDb.query).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
  test.each([['pending', false], ['confidence', false], ['pending', true], ['confidence', true]])(
    'automatic held %s notification gap=%s preserves current reference and command meaning', async (kind, gap) => {
    const value = await automaticPolicyReviewFixture();
    value.ctx.baselineResult.candidate_bound_verification = { status_id: 'confirmed' };
    value.ctx.baselineResult.ai_advisory = { version: 'classification.ai_advisory.v1', status_id: 'earlier_advisory' };
    jest.spyOn(policyEngine, 'evaluateItem').mockResolvedValue(value.result);
    const stage = await runPolicyRecheckStage(value.ctx);
    expect(stage.policyGate.shouldAdopt).toBe(true);
    expect(stage.pass2Candidate.ai_advisory).toBeNull();
    const published = publishCurrentPolicyReviewFrame(stage.pass2Candidate, { ...stage.pass2Candidate });
    const frame = projectCurrentPolicyReviewFrame(holdCurrentPolicyReviewFrame(published, value.item));
    const routeSafety = buildClassificationRouteSafetyProjection(evaluateClassificationRouteSafety({ result: published }));
    const metadata = rememberSavedCurrentPolicyReview(published, { ...value.item, title: 'Owned held automatic review',
      policyResult: value.original, classification_details: { current_policy_review: gap ? { ...frame, status: 'evidence_gap', policy: null } : frame,
        route_safety: routeSafety, ai_advisory: published.ai_advisory } }, 77);
    const question = normalizePolicyRuntimeQuestion({ metadata: value.item, libraries: value.libraries, policyResult: value.result });
    const result = { ...published, classification_id: 77, needs_clarification: true, route_safety: routeSafety,
      policy_question: question, clarification: question };
    const contract = buildPolicyRuntimeQuestionAnswerContract({ classification: { ...value.item, id: 77,
      method: result.method, metadata, confidence: 90 }, question });
    expect(result.candidate_bound_verification).toBeNull();
    expect(contract.decision_summary.ai_advisory).toBeNull();
    const earlierMetadata = structuredClone(metadata);
    earlierMetadata.classification_details.ai_advisory = value.ctx.baselineResult.ai_advisory;
    const earlierContract = buildPolicyRuntimeQuestionAnswerContract({ classification: { ...value.item, id: 77,
      method: result.method, metadata: earlierMetadata, confidence: 90 }, question });
    expect(earlierContract.recommendation).toEqual(contract.recommendation);
    expect(earlierContract.fingerprint).not.toBe(contract.fingerprint);
    expect(contract.recommendation.leading_destination).toEqual(gap ? null : expect.objectContaining({ library_id: 101, evidence_score: 90 }));
    const send = jest.fn(async () => ({ id: 'owned-auto-message' }));
    await (kind === 'confidence' ? sendConfidenceBasedNotification : sendPendingDecisionNotification)(metadata, result, {
      client: { channels: { fetch: async () => ({ send }) } }, channelId: 'owned-channel',
      config: { enabled: true, notify_on_classification: true, notify_on_pending_items: true }, warnFn: jest.fn(),
    });
    expect(send).toHaveBeenCalledTimes(1);
    const payload = send.mock.calls[0][0], buttons = payload.components[0].components.map(button => button.data);
    for (const button of buttons) expect(button.custom_id).toContain(`_${contract.fingerprint}`);
    expect(buttons.some(button => button.style === 3)).toBe(!gap);
    if (!gap) expect(payload.embeds[0].data.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'Policy score: Owned destination 0', value: '90%' }),
    ]));
    expect(JSON.stringify(payload)).not.toContain('80%');
  });
  test.each(['pending', 'confidence'])('select-only %s notification retains technical score and explicit neutral buttons', async kind => {
    const value = await adoptedSelectPolicyReviewFixture();
    const question = normalizePolicyRuntimeQuestion({ metadata: value.item, libraries: value.libraries, policyResult: value.result });
    const metadata = rememberSavedCurrentPolicyReview(value.published, { ...value.item, title: 'Owned select review',
      policyResult: value.ctx.policyResult, classification_details: { current_policy_review: value.frame } }, 77);
    const result = { ...value.published, classification_id: 77, clarification: question, policy_question: question };
    const contract = buildPolicyRuntimeQuestionAnswerContract({ classification: { ...value.item, id: 77,
      method: result.method, metadata, confidence: result.confidence }, question });
    expect(contract.recommendation.leading_destination).toBeNull();
    expect(contract.recommendation.policy_destination).toMatchObject({ library_id: 101, evidence_score: 70 });
    const send = jest.fn(async () => ({ id: 'owned-select-message' }));
    await (kind === 'confidence' ? sendConfidenceBasedNotification : sendPendingDecisionNotification)(metadata, result, {
      client: { channels: { fetch: async () => ({ send }) } }, channelId: 'owned-channel',
      config: { enabled: true, notify_on_classification: true, notify_on_pending_items: true }, warnFn: jest.fn(),
    });
    expect(send).toHaveBeenCalledTimes(1);
    const payload = send.mock.calls[0][0], buttons = payload.components[0].components.map(button => button.data);
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      expect(button.custom_id).toContain(`_${contract.fingerprint}`);
      expect(button.style).not.toBe(3); // Discord success styling denotes the primary shortcut.
    }
    expect(payload.embeds[0].data.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'Policy score: Owned destination 0', value: '70%' }),
    ]));
  });
  test.each([['pending', false, 'prompt_confirm'], ['confidence', false, 'prompt_confirm'],
    ['pending', true, 'prompt_confirm'], ['confidence', true, 'prompt_confirm'],
    ['pending', false, 'prompt_select'], ['confidence', false, 'prompt_select']])(
    'adopted %s notification retained=%s action=%s uses the current advisory fingerprint across both saved contracts', async (kind, retained, action) => {
    const value = await ragRecheckAdviceFixture({ action, confidence: 75, afterEvaluate: row => { row.score = 70; } });
    const earlierAdvisory = { version: 'classification.ai_advisory.v1', status_id: 'earlier_advisory', mode: 'verification',
      source_format: 'earlier_pass', message: 'Earlier advisory', deterministic_candidate: {
        library_id: 2001, library_name: 'Earlier destination',
      }, proposed_destination: null };
    value.ctx.baselineResult.ai_advisory = earlierAdvisory;
    jest.spyOn(policyEngine, 'evaluateItem').mockResolvedValue(value.result);
    jest.spyOn(ragLoopResilienceManager, 'canRun').mockReturnValue({ allowed: true });
    const stage = await runPolicyRecheckStage(value.ctx);
    const aiClassify = jest.fn(async (metadata, libraries, signalContext, options) => {
      enterAdoptedRagVerification(options.adoptedRagVerification, { metadata, libraries, signalContext }, options.verificationCandidate);
      return createCandidateBoundVerificationResult({ metadata, libraries, signalContext },
        { candidate: { library: libraries[0] } }, { valid: true, decision: 'CONFIRM' });
    });
    const rerun = await runAiRerunStage({ ...value.ctx, policyAfter: stage.policyAfter, existingCandidate: stage.pass2Candidate,
      ...(retained ? { aiCallsUsed: 2 } : {}),
      policyRecheckStage: stage, aiClassify,
    });
    expect(aiClassify).toHaveBeenCalledTimes(retained || action === 'prompt_select' ? 0 : 1);
    expect(rerun.pass2Candidate.ai_advisory).toBeNull();
    const published = publishCurrentPolicyReviewFrame(rerun.pass2Candidate, { ...rerun.pass2Candidate });
    const frame = projectCurrentPolicyReviewFrame(holdCurrentPolicyReviewFrame(published, value.item));
    const metadata = rememberSavedCurrentPolicyReview(published, { ...value.item, title: 'Current adopted review',
      policyResult: value.ctx.policyResult, classification_details: { current_policy_review: frame,
        ai_advisory: published.ai_advisory } }, 77);
    const question = normalizePolicyRuntimeQuestion({ metadata: value.item, libraries: value.libraries, policyResult: value.result });
    // Both entry points receive the awaiting-decision state established by persistence.
    const result = { ...published, classification_id: 77, needs_clarification: true,
      policy_question: question, clarification: question };
    const classification = { ...value.item, id: 77, method: result.method, metadata, confidence: 75 };
    const contract = buildPolicyRuntimeQuestionAnswerContract({ classification, question });
    if (retained || action === 'prompt_select') {
      expect(rerun.pass2Candidate).toBe(stage.pass2Candidate);
      expect(result.ai_advisory).toBeNull();
      expect(contract.decision_summary.ai_advisory).toBeNull();
    }
    const oldContract = buildPolicyRuntimeQuestionAnswerContract({ classification: { ...classification,
      metadata: { ...metadata, classification_details: { ...metadata.classification_details, ai_advisory: earlierAdvisory } },
    }, question });
    expect(contract.recommendation).toEqual(oldContract.recommendation);
    if (action === 'prompt_select') {
      expect(contract.recommendation.leading_destination).toBeNull();
      expect(contract.recommendation.policy_destination).toMatchObject({ library_id: 101, evidence_score: 70 });
      expect(frame.version).toBe('policy.current_review.v2');
    } else expect(contract.recommendation.leading_destination).toMatchObject({ library_id: 101, evidence_score: 70 });
    expect(contract.fingerprint).not.toBe(oldContract.fingerprint);
    const answer = fingerprint => ({ contract_version: contract.version, contract_fingerprint: fingerprint,
      action_id: 'confirm_destination', destination_library_id: 101 });
    expect(validatePolicyRuntimeQuestionAnswer({ classification, question, answer: answer(contract.fingerprint) }).ok).toBe(true);
    expect(validatePolicyRuntimeQuestionAnswer({ classification, question, answer: answer(oldContract.fingerprint) }).ok).toBe(false);
    const send = jest.fn(async () => ({ id: 'current-adopted-message' }));
    await (kind === 'confidence' ? sendConfidenceBasedNotification : sendPendingDecisionNotification)(metadata, result, {
      client: { channels: { fetch: async () => ({ send }) } }, channelId: 'owned-channel',
      config: { enabled: true, notify_on_classification: true, notify_on_pending_items: true }, warnFn: jest.fn(),
    });
    expect(send).toHaveBeenCalledTimes(1);
    for (const button of send.mock.calls[0][0].components[0].components) {
      expect(button.data.custom_id).toContain(`_${contract.fingerprint}`);
      expect(button.data.custom_id).not.toContain(`_${oldContract.fingerprint}`);
    }
  });
  test.each(['pending', 'confidence', 'gap'])('current %s notification uses the saved shared contract and numeric score', async kind => {
    const value = await currentPolicyReviewFixture();
    const question = normalizePolicyRuntimeQuestion({ metadata: value.item, libraries: value.libraries, policyResult: value.result });
    const frame = kind === 'gap' ? { ...value.frame, status: 'evidence_gap', policy: null } : value.frame;
    const metadata = rememberSavedCurrentPolicyReview(value.published, { ...value.item, title: 'Owned current review',
      policyResult: value.ctx.policyResult, classification_details: { current_policy_review: frame } }, 77);
    const result = { ...value.published, classification_id: 77, clarification: question, policy_question: question };
    const contract = buildPolicyRuntimeQuestionAnswerContract({ classification: { ...value.item, id: 77,
      method: result.method, metadata, confidence: 75 }, question });
    const send = jest.fn(async () => ({ id: 'owned-current-message' })), fallback = jest.fn();
    const context = { client: { channels: { fetch: async () => ({ send }) } }, channelId: 'owned-channel',
      config: { enabled: true, notify_on_classification: true, notify_on_pending_items: true },
      sendClassificationNotification: fallback, warnFn: jest.fn() };
    await (kind === 'confidence' ? sendConfidenceBasedNotification : sendPendingDecisionNotification)(metadata, result, context);
    expect(send).toHaveBeenCalledTimes(1); expect(fallback).not.toHaveBeenCalled();
    const payload = send.mock.calls[0][0], buttons = payload.components[0].components.map(button => button.data);
    for (const button of buttons) expect(button.custom_id).toContain(`_${contract.fingerprint}`);
    if (kind === 'gap') expect(contract.recommendation.leading_destination).toBeNull();
    else expect(payload.embeds[0].data.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'Policy score: Owned destination 0', value: '70%' }),
    ]));
    expect(JSON.stringify(payload)).not.toContain('80%');
  });
  test.each(['classify', 'recovery'])('fresh %s unresolved advice produces explicit destination buttons without a primary recommendation', async kind => {
    const libraries = [{ id: 15, name: 'Movies', media_type: 'movie', is_active: true },
      { id: 14, name: 'Arbitrary label', media_type: 'movie', is_active: true }];
    const metadata = { title: 'Owned unresolved notification', media_type: 'movie' };
    const result = kind === 'recovery' ? buildAiUnavailableResult({ libraries, confidence: 65,
      isTransientAiAvailability: false, suggestedLibrary: null })
      : new AIResponseParser().parse('Invalid narrative', { libraries, metadata,
        signalContext: { confidence: 99, suggestedLibrary: libraries[0] } }, { mode: 'classify' });
    result.classification_id = 78;
    result.policy_question = normalizePolicyRuntimeQuestion({ question: result.policy_question, result, metadata, libraries });
    const send = jest.fn().mockResolvedValue({ id: 'owned-message' });
    expect(await sendPendingDecisionNotification(metadata, result, {
      client: { channels: { fetch: async () => ({ send }) } }, channelId: 'owned-channel',
      config: { enabled: true, notify_on_pending_items: true }, warnFn: jest.fn(),
    })).toMatchObject({ sent: true });
    const payload = send.mock.calls[0][0];
    const buttons = payload.components[0].components.map(button => button.data);
    expect(buttons.map(button => button.label)).toEqual(['Resolve in Movies', 'Resolve in Arbitrary label']);
    expect(JSON.stringify(payload)).not.toContain('Classifarr recommends');
    const contract = buildPolicyRuntimeQuestionAnswerContract({ classification: { ...metadata,
      id: 78, status: 'awaiting_decision', library_id: null }, question: result.policy_question });
    expect(contract.recommendation.leading_destination).toBeNull();
  });
  test('preserves typed identity for a bound purpose card in the emitted fingerprint', async () => {
    const fixture = purposeMatchFixture({ origin: 'mixed' });
    const libraries = [{ id: 4, name: 'Animation', media_type: 'movie', is_active: true },
      { id: 5, name: 'Movies', media_type: 'movie', is_active: true }];
    const policyResult = { ranked: [fixture.candidate, { library_id: 5, score: 60 }] };
    const question = normalizePolicyRuntimeQuestion({ metadata: fixture.item, libraries, policyResult });
    const metadata = { ...fixture.sourceMetadata, ...fixture.item, title: 'Synthetic typed review', policyResult };
    const result = { classification_id: 77, method: fixture.classification.method, confidence: 70, policy_question: question };
    const contract = buildPolicyRuntimeQuestionAnswerContract({ classification: { ...fixture.classification, id: 77, metadata, confidence: 70 }, question });
    expect(contract.decision_summary.deterministic.candidate_evidence_card.purpose_evidence.origin).toBe('mixed');
    const send = jest.fn().mockResolvedValue({ id: 'synthetic-message' });
    await sendPendingDecisionNotification(metadata, result, { client: { channels: { fetch: jest.fn().mockResolvedValue({ send }) } },
      channelId: 'synthetic-channel', config: { enabled: true }, warnFn: jest.fn() });
    const buttons = send.mock.calls[0][0].components[0].components.map(button => button.data);
    expect(buttons[0]).toMatchObject({ custom_id: `ai_answer_77_c_4_${contract.fingerprint}`, style: 3 });
    expect(buttons[1]).toMatchObject({ custom_id: `ai_answer_77_c_5_${contract.fingerprint}`, style: 2 });
  });
  test('emits the same fingerprint as persisted-row validation and offers no positional default during disagreement', async () => {
    const question = normalizedPolicyQuestion();
    const metadata = { title: 'Synthetic review', year: 2026, media_type: 'movie', classification_details: {
      candidate_adjudication: { version: 'policy.candidate_adjudication.v1', status_id: 'proposed', candidate_count: 2,
        proposed_destination: { library_id: 14, library_name: 'Untrusted alternate name' } } } };
    const result = { classification_id: 77, method: 'ai_verified', confidence: 99, reason: 'Review required', policy_question: question };
    const classification = { id: 77, title: metadata.title, year: metadata.year, media_type: metadata.media_type,
      metadata: JSON.stringify(metadata), method: result.method, confidence: '99.00', reason: result.reason };
    const contract = buildPolicyRuntimeQuestionAnswerContract({ classification, question });
    const send = jest.fn().mockResolvedValue({ id: 'synthetic-message' });
    await sendPendingDecisionNotification(metadata, result, { client: { channels: { fetch: jest.fn().mockResolvedValue({ send }) } },
      channelId: 'synthetic-channel', config: { enabled: true }, warnFn: jest.fn() });
    const payload = send.mock.calls[0][0];
    const buttons = payload.components[0].components.map(button => button.data);
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      const [, , , action, destination, fingerprint] = button.custom_id.split('_');
      // Fingerprints use URL-safe characters including underscores; read the fixed prefix instead.
      expect(button.custom_id).toBe(`ai_answer_77_c_${destination}_${contract.fingerprint}`);
      expect(action).toBe('c');
      expect(fingerprint).toBeDefined();
      expect(button.style).toBe(2);
      expect(validatePolicyRuntimeQuestionAnswer({ classification, question, answer: {
        contract_version: contract.version, contract_fingerprint: contract.fingerprint,
        action_id: 'confirm_destination', destination_library_id: Number(destination) } }).ok).toBe(true);
    }
    expect(payload.embeds[0].data.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'AI comparison (advisory)', value: 'Family' }),
      expect.objectContaining({ name: 'Policy score: Movies', value: '80%' }),
      expect.objectContaining({ name: 'Question', value: 'Choose a destination for this item.' }),
    ]));
    expect(JSON.stringify(payload)).not.toContain('Untrusted alternate name');
    expect(JSON.stringify(payload)).not.toContain('99%');
  });
  beforeEach(() => {
    mockDb.query.mockReset();
    mockDb.query.mockResolvedValue({ rows: [] });
    deliver.mockClear();
  });

  test('delegates a pending item embed to durable delivery', async () => {
    const send = jest.fn().mockResolvedValue({ id: 'discord-message-1' });
    const client = {
      channels: {
        fetch: jest.fn().mockResolvedValue({ send }),
      },
    };
    const warnFn = jest.fn();

    const result = await sendPendingDecisionNotification(
      {
        title: 'Office Romance',
        year: 2026,
        media_type: 'movie',
      },
      {
        classification_id: 77,
        confidence: 72,
        pending_reason: 'Needs clarification',
        policy_question: normalizedPolicyQuestion(),
      },
      {
        client,
        channelId: 'channel-1',
        config: { enabled: true, notify_on_pending_items: true },
        warnFn,
      },
    );

    expect(result).toEqual({ sent: true, messageId: 'discord-message-1' });
    expect(client.channels.fetch).toHaveBeenCalledWith('channel-1');
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      embeds: expect.arrayContaining([expect.any(Object)]),
      components: expect.arrayContaining([expect.any(Object)]),
    }));
    expect(deliver).toHaveBeenCalledWith(expect.objectContaining({
      classificationId: 77, kind: 'pending', client, channelId: 'channel-1',
    }));
    expect(warnFn).not.toHaveBeenCalled();
  });

  describe('the reason in the message', () => {
    const DETAILS = {
      version: 'classification.route_safety.v1', primary_gate: null,
      blocking_gates: [{ id: 'administrative_confirmation_required', label: 'Invented', message: 'Invented' }],
    };
    const send = async ({ metadata = {}, result = {}, routing = null, decision = null, names = [] }) => {
      mockDb.query.mockImplementation(async (sql) => {
        if (!sql.includes('FROM libraries')) return { rows: [{ discord_message_id: null, routing, destination_decision: decision }] };
        if (names instanceof Error) throw names;
        return { rows: names };
      });
      const deliverTo = jest.fn(async () => ({ id: 'synthetic-message' })), warnFn = jest.fn();
      const sent = { classification_id: 92, confidence: 72, pending_reason: 'Text of the decision', policy_question: normalizedPolicyQuestion(), ...result };
      const item = { title: 'Invented title', media_type: 'movie', ...metadata };
      await sendPendingDecisionNotification(item, sent, { client: { channels: { fetch: async () => ({ send: deliverTo }) } },
        channelId: 'synthetic-channel', config: { enabled: true, notify_on_pending_items: true }, warnFn });
      expect(warnFn).not.toHaveBeenCalled();
      const answerContract = buildPolicyRuntimeQuestionAnswerContract({ classification: { ...item, id: 92, metadata: item }, question: sent.policy_question });
      return { shown: deliverTo.mock.calls[0][0].embeds[0].data.fields.find(({ name }) => name === 'Reason').value,
        block: contents => buildPlacementQuestionReason({ answerContract, contents, libraryNames: new Map(names.map?.(({ id, name }) => [id, name])),
          classification: { pending_reason: sent.pending_reason, metadata: { classification_details: { ...item.classification_details,
            ...(routing ? { routing } : {}), destination_decision: decision } } } }) };
    };
    /** A decision for which one library was skipped, because the title has no value for its limit. */
    const skipping = (libraryId) => {
      const collector = createContentsEvaluationCollector({});
      collector.record({ id: 1, library_id: libraryId }, { candidate_diagnostics: { policy_constraints: { failed: false, unknown_count: 1 } }, native_intent_runtime: {} });
      return { policyResult: collector.attachTo({ action: 'auto_classify', ranked: [] }) };
    };

    test.each([
      ['a best guess', {}, 'Classifarr has a best guess for Invented title, but is not sure enough to place it alone.'],
      ['the setting to ask first', { metadata: { classification_details: { route_safety: DETAILS } } }, 'You asked Classifarr to check with you before every placement.'],
      ['a paused library', { routing: 'library_paused' }, 'Automatic placement into Movies is paused, so Classifarr is asking.'],
    ])('is the headline that the app shows for %s', async (_name, input, headline) => {
      const { shown, block } = await send(input);
      expect(shown).toBe(headline);
      expect(block(null).headline).toBe(headline);
    });

    test('names the library that was skipped for an unreadable limit', async () => {
      const input = { routing: 'hard_limit_unreadable', result: skipping(9) };
      const { shown, block } = await send({ ...input, names: [{ id: 9, name: 'Invented library 9' }] });
      expect(shown).toBe("Classifarr couldn't check a limit of Invented library 9 for Invented title.");
      expect(block({ status: 'pending', result: null, request: { excluded: [{ libraryId: 9, reason: 'hard_limit_unknown' }] } }).headline).toBe(shown);
    });

    test.each([
      ['library_paused', 'Automatic placement into Invented library 9 is paused, so Classifarr is asking.'],
      ['placement_pause_unknown', "Classifarr couldn't finish checking Invented title."],
      ['automatic_threshold_unknown', "Classifarr couldn't finish checking Invented title."],
      ['below_automatic_threshold', 'Classifarr has a best guess for Invented title, but is not sure enough to place it alone.'],
    ])('says for %s what the app says, also about a library that the question does not offer', async (routing, headline) => {
      const decision = { version: 'classification.destination_decision.v1', mediaType: 'movie', tmdbId: 7, method: 'policy_auto', status: 'completed', libraryId: 9 };
      const { shown, block } = await send({ routing, decision, names: [{ id: 9, name: 'Invented library 9' }] });
      expect(shown).toBe(headline);
      expect(block(null).headline).toBe(headline);
    });

    test('never keeps the message from being sent', async () => {
      const { shown } = await send({ routing: 'hard_limit_unreadable', result: skipping(9), names: new Error('invented outage') });
      expect(shown).not.toMatch(/invented outage|undefined|null/);
      expect((await send({ result: { policy_question: null } })).shown).toBe('Text of the decision');
    });
  });

  test('sends only explicitly configured pending mentions', async () => {
    const send = jest.fn().mockResolvedValue({ id: 'discord-message-2' });
    const client = {
      channels: {
        fetch: jest.fn().mockResolvedValue({ send }),
      },
    };

    await sendPendingDecisionNotification(
      { title: 'Example', media_type: 'movie' },
      { classification_id: 88, confidence: 60 },
      {
        client,
        channelId: 'channel-1',
        config: {
          enabled: true,
          notify_on_pending_items: true,
          pending_mention_here: true,
          pending_mention_type: 'role',
          pending_mention_target_id: '123456789012345678',
        },
        warnFn: jest.fn(),
      },
    );

    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      content: '@here <@&123456789012345678>',
      allowedMentions: {
        parse: ['everyone'],
        users: [],
        roles: ['123456789012345678'],
      },
    }));
  });

  test('renders one contract-bound native destination action', async () => {
    const send = jest.fn().mockResolvedValue({ id: 'discord-message-native' });
    const client = {
      channels: {
        fetch: jest.fn().mockResolvedValue({ send }),
      },
    };

    await sendPendingDecisionNotification(
      { title: 'Animated Example', year: 2026, media_type: 'movie' },
      {
        classification_id: 90,
        confidence: 65,
        policy_question: {
          version: 'policy.runtime_question_persistence.v1',
          question: 'Is Animated Movies the right destination?',
          runtimeQuestion: {
            contractVersion: 'policy.runtime_question_reduction.v1',
          },
          runtimeQuestionReductionPlan: {
            version: 'policy.runtime_question_reduction.v1',
          },
          options: [
            {
              label: 'Resolve current item',
              outcomeId: 'resolve_current_item',
              library_id: 6,
            },
            {
              label: 'Do not learn',
              outcomeId: 'do_not_learn',
            },
          ],
          meta: {
            runtime_question_persistence: {
              destinationLibraryId: 6,
              destinationLibraryName: 'Animated Movies',
            },
          },
        },
      },
      {
        client,
        channelId: 'channel-1',
        config: { enabled: true, notify_on_pending_items: true },
        warnFn: jest.fn(),
      },
    );

    const payload = send.mock.calls[0][0];
    const buttons = payload.components[0].components.map(button => button.data);
    const fields = payload.embeds[0].data.fields;

    expect(buttons).toEqual([
      expect.objectContaining({
        custom_id: expect.stringMatching(/^ai_answer_90_c_6_[A-Za-z0-9_-]{22}$/),
        label: 'Resolve in Animated Movies',
      }),
    ]);
    expect(buttons.map(button => button.label)).not.toContain('Confirm');
    expect(fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'Another destination', value: expect.stringContaining('Classifarr') }),
    ]));
  });

  test('fails closed without generic buttons when a native envelope cannot be safely presented', async () => {
    const send = jest.fn().mockResolvedValue({ id: 'discord-message-invalid-native' });
    const client = {
      channels: {
        fetch: jest.fn().mockResolvedValue({ send }),
      },
    };

    await sendPendingDecisionNotification(
      { title: 'Invalid Native', media_type: 'movie' },
      {
        classification_id: 91,
        policy_question: {
          version: 'policy.runtime_question_persistence.v1',
          runtimeQuestion: { contractVersion: 'policy.runtime_question_reduction.v1' },
          runtimeQuestionReductionPlan: { version: 'policy.runtime_question_reduction.v1' },
          options: [{ label: 'Resolve current item', outcomeId: 'resolve_current_item', library_id: 6 }],
          meta: { runtime_question_persistence: { destinationLibraryId: 6 } },
        },
      },
      {
        client,
        channelId: 'channel-1',
        config: { enabled: true, notify_on_pending_items: true },
        warnFn: jest.fn(),
      },
    );

    const payload = send.mock.calls[0][0];
    expect(payload.components).toEqual([]);
    expect(payload.embeds[0].data.description).toContain('cannot be safely displayed');
  });

  test('skips when pending notifications are disabled', async () => {
    const result = await sendPendingDecisionNotification(
      { title: 'Example', media_type: 'movie' },
      { classification_id: 7 },
      {
        client: { channels: { fetch: jest.fn() } },
        channelId: 'channel-1',
        config: { enabled: true, notify_on_pending_items: false },
        warnFn: jest.fn(),
      },
    );

    expect(result).toEqual({ sent: false, reason: 'disabled' });
    expect(mockDb.query).not.toHaveBeenCalled();
  });

  test('skips duplicate sends when classification already has a Discord message', async () => {
    mockDb.query.mockResolvedValueOnce({ rows: [{ discord_message_id: 'existing-message' }] });
    const fetch = jest.fn();

    const result = await sendPendingDecisionNotification(
      { title: 'Example', media_type: 'movie' },
      { classification_id: 7 },
      {
        client: { channels: { fetch } },
        channelId: 'channel-1',
        config: { enabled: true, notify_on_pending_items: true },
        warnFn: jest.fn(),
      },
    );

    expect(result).toEqual({ sent: false, reason: 'already_notified' });
    expect(fetch).not.toHaveBeenCalled();
  });
});
