/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// The database side of these controls is covered by integration/title-move-recording.test.mjs.
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { EmbedBuilder } from 'discord.js';
import { classificationMoveRevision, moveBlocked } from '../services/reclassificationMoveContract.mjs';
import { AppError } from '../utils/appError.mjs';

const persistDiscordCorrection = jest.fn(), executeReclassification = jest.fn(), routeAfterClarification = jest.fn();
const send = jest.fn(), query = jest.fn(), isRequireAllConfirmationsEnabled = jest.fn();
const getTierFromPolicyThresholds = jest.fn(), getTierForConfidence = jest.fn();
jest.unstable_mockModule('../config/database.mjs', () => ({ query, default: { query } }));
jest.unstable_mockModule('../services/discordCorrectionPersistence.mjs', () => ({ persistDiscordCorrection }));
jest.unstable_mockModule('../services/reclassificationService.mjs', () => ({ reclassificationService: { executeReclassification } }));
jest.unstable_mockModule('../services/discordClarificationRouting.mjs', () => ({ routeAfterClarification }));
jest.unstable_mockModule('../services/classificationOutcomeService.mjs', () => ({ classificationOutcomeService: {} }));
jest.unstable_mockModule('../services/discordDelivery.mjs', () => ({ discordDelivery: { send } }));
jest.unstable_mockModule('../services/ragRetriever.mjs', () => ({ ragRetriever: { findSimilarItems: async () => [] } }));
jest.unstable_mockModule('../services/clarificationService.mjs', () => ({ clarificationService: {
  isRequireAllConfirmationsEnabled, getTierFromPolicyThresholds, getTierForConfidence } }));
const { processCorrection } = await import('../services/discordCorrectionHandler.mjs');
const { sendConfidenceBasedNotification } = await import('../services/discordConfidenceNotification.mjs');

beforeEach(() => jest.resetAllMocks());

describe('correcting a title that was sent', () => {
  const classification = { id: '9007199254740993', library_id: 3, media_type: 'movie', title: 'Generated', status: 'routed',
    metadata: { classification_details: { routing: 'routed' } } };
  let interaction;
  beforeEach(() => {
    persistDiscordCorrection.mockResolvedValue({ move: true, classification, newLibraryName: 'Generated B' });
    interaction = { user: { username: 'u'.repeat(120) }, deferUpdate: jest.fn(), editReply: jest.fn(), followUp: jest.fn(),
      message: { embeds: [new EmbedBuilder().setTitle('Generated')], edit: jest.fn() } };
  });
  const press = () => processCorrection(classification.id, 4, interaction, {});
  const result = call => call.mock.calls[0][0].embeds[0].data.fields.at(-1).value;

  test('uses the move action, bound to the title as it was checked, and sends nothing itself', async () => {
    await press();
    expect(executeReclassification).toHaveBeenCalledWith({ classificationId: classification.id, targetLibraryId: 4,
      correctedBy: `discord:${'u'.repeat(92)}`, recording: { outcomeSource: 'discord_correction' },
      expectedRevision: classificationMoveRevision(classification) });
    expect(result(interaction.editReply)).toBe('Moved to Generated B and recorded.');
    expect(interaction.editReply.mock.calls[0][0].components).toEqual([]);
    expect(interaction.followUp).not.toHaveBeenCalled();
    expect(routeAfterClarification).not.toHaveBeenCalled();
  });

  test.each([[true, ' Open Classifarr to record it without moving.'], [undefined, '']])(
    'a refused move keeps the buttons (nothing started: %s)', async (recordOnly, advice) => {
      executeReclassification.mockRejectedValue(Object.assign(moveBlocked('move_busy', 'Retry shortly.'), { recordOnly }));
      await press();
      expect(interaction.followUp).toHaveBeenCalledWith({ content: `Couldn't move it: Retry shortly.${advice}`, ephemeral: true });
      expect(interaction.editReply).not.toHaveBeenCalled();
    });

  test('a stopped move says what is left to do, once', async () => {
    executeReclassification.mockRejectedValue(Object.assign(moveBlocked('move_classification_changed', 'You can record it.'), { recordOnly: true }));
    await press();
    expect(interaction.followUp).toHaveBeenCalledWith({ content: "Couldn't move it: You can record it. Open Classifarr to do that.", ephemeral: true });
  });

  test('an unfinished move is announced as such', async () => {
    executeReclassification.mockRejectedValue(new AppError('x', 503, { code: 'move_dependency_unavailable' }));
    await press();
    expect(result(interaction.editReply)).toBe('The move is being finished.');
  });

  test('a finished move is never reported as failed because Discord no longer accepts the reply', async () => {
    interaction.editReply.mockRejectedValue(new Error('Unknown Webhook'));
    await press();
    expect(result(interaction.message.edit)).toBe('Moved to Generated B and recorded.');
    interaction.message.edit.mockRejectedValue(new Error('Missing Access'));
    await press();
    expect(interaction.followUp).not.toHaveBeenCalled();
  });

  test('an unexpected failure is reported without details', async () => {
    executeReclassification.mockRejectedValue(Object.assign(new Error('secret'), { code: 'ECONNRESET' }));
    await press();
    expect(interaction.followUp).toHaveBeenCalledWith({ content: 'Failed to process correction', ephemeral: true });
  });
});

describe('the message about a classified title', () => {
  const auto = { tier: 'auto', action: 'auto_route', description: 'Policy threshold met - auto route' };
  async function notify(result = {}, { status = 'completed', confirmAll = false } = {}) {
    query.mockResolvedValue({ rows: [{ status, discord_message_id: null }] });
    isRequireAllConfirmationsEnabled.mockResolvedValue(confirmAll);
    await sendConfidenceBasedNotification({ title: 'Generated', media_type: 'movie' }, { classification_id: 7, confidence: 95,
      library_id: 3, library_name: 'Generated A', method: 'policy_auto', libraries: [], ...result }, {
      client: { channels: { fetch: async () => ({}) } }, channelId: '222222222222222222', warnFn: jest.fn(),
      config: { enabled: true, notify_on_classification: true }, sendClassificationNotification: jest.fn() });
    const { clarificationStatus, payload: { embeds: [embed], components } } = send.mock.calls[0][0];
    return { clarificationStatus, description: embed.data.description,
      buttons: components.flatMap(row => row.toJSON().components.map(button => [button.custom_id, button.label])) };
  }

  test.each([null, { tier: 'clarify', action: 'clarify_questions' }])('a placed title is announced as placed, whatever its confidence', async tier => {
    getTierForConfidence.mockResolvedValue(tier);
    const message = await notify({ placed_automatically: true, confidence: 40 }, { status: 'routed', confirmAll: true });
    expect(message).toEqual({ clarificationStatus: 'auto_route',
      description: expect.stringMatching(/Automatically routed to: Generated A\*\*\nChoose "Wrong library" to move it\.$/),
      buttons: [['verify_yes_7', '\u2713 Looks right'], ['verify_no_7', '\u2717 Wrong library']] });
  });

  test.each([undefined, false, 'true', 1])('high confidence alone never announces a placement (%s)', async placed => {
    getTierFromPolicyThresholds.mockReturnValue(auto);
    const message = await notify({ placed_automatically: placed });
    expect(message.clarificationStatus).toBe('verify_buttons');
    expect(message.description).toContain('Suggested library: Generated A');
    expect(message.description).not.toMatch(/routed|route/i);
    expect(message.buttons).toEqual([['verify_yes_7', '\u2713 Yes, Correct'], ['verify_no_7', '\u2717 No, Choose Different']]);
  });

  test('a remembered title that was sent on says so', async () => {
    getTierForConfidence.mockResolvedValue(auto);
    expect((await notify({}, { status: 'routed' })).description).toContain('Already sent to this library.');
  });

  test('other message kinds are chosen as before', async () => {
    getTierForConfidence.mockResolvedValue({ tier: 'clarify', action: 'clarify_questions', description: 'Requires clarification' });
    expect(await notify({ confidence: 55 })).toMatchObject({ clarificationStatus: 'clarify_questions', buttons: [],
      description: expect.stringContaining('Requires clarification') });
  });
});
