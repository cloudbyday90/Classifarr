/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeEach, expect, jest, test } from '@jest/globals';
const send = jest.fn();
const sendPending = jest.fn();
const query = jest.fn().mockResolvedValue({ rows: [] });
const embed = {};
const tier = { action: 'auto_classify' };
jest.unstable_mockModule('../config/database.mjs', () => ({ query }));
jest.unstable_mockModule('../services/discordDelivery.mjs', () => ({ discordDelivery: { send } }));
jest.unstable_mockModule('../services/discordNotificationBuilder.mjs', () => ({ buildSimpleNotificationEmbed: () => embed }));
// This suite isolates ordinary delivery wiring; scoped pending rendering has real-builder controls.
jest.unstable_mockModule('../services/discordPendingNotification.mjs', () => ({ sendPendingDecisionNotification: sendPending }));
jest.unstable_mockModule('../services/discordTieredEmbedBuilder.mjs', () => ({ createTieredEmbed: async () => embed }));
jest.unstable_mockModule('../services/discordNotificationComponents.mjs', () => ({
  createCorrectionComponents: async () => [], createTieredComponents: () => [],
}));
jest.unstable_mockModule('../services/clarificationService.mjs', () => ({ clarificationService: {
  isRequireAllConfirmationsEnabled: async () => false, getTierFromPolicyThresholds: () => tier,
} }));
const { sendClassificationNotification } = await import('../services/discordClassificationNotification.mjs');
const { sendConfidenceBasedNotification } = await import('../services/discordConfidenceNotification.mjs');
beforeEach(() => {
  jest.clearAllMocks();
  query.mockReset().mockResolvedValue({ rows: [] });
  send.mockReset().mockResolvedValue({ sent: false, reason: 'delivery_unconfirmed' });
});

test.each([
  ['classification', sendClassificationNotification], ['confidence', sendConfidenceBasedNotification],
])('%s returns the receipt outcome and never sends independently', async (kind, notify) => {
  const channel = { send: jest.fn() };
  const context = { client: { channels: { fetch: jest.fn().mockResolvedValue(channel) } },
    channelId: '222222222222222222', config: { enabled: true, notify_on_classification: true }, warnFn: jest.fn() };
  expect(await notify({ title: 'Fixture' }, { classification_id: 7, confidence: 90 }, context))
    .toEqual({ sent: false, reason: 'delivery_unconfirmed' });
  expect(send).toHaveBeenCalledWith(expect.objectContaining({
    classificationId: 7, kind, channel, client: context.client, config: context.config,
    payload: { embeds: [embed], components: [] },
    ...(kind === 'confidence' ? { clarificationStatus: tier.action } : {}),
  }));
  expect(channel.send).not.toHaveBeenCalled();
});

test('confidence notification lets the existing pending sender own an unsent pending row', async () => {
  query.mockResolvedValueOnce({ rows: [{ status: 'awaiting_decision', discord_message_id: null }] });
  const metadata = { title: 'Pending fixture' };
  const result = { classification_id: 7, confidence: 60 };
  const context = { client: { channels: { fetch: jest.fn() } },
    channelId: '222222222222222222', config: { enabled: true, notify_on_classification: true }, warnFn: jest.fn() };
  await sendConfidenceBasedNotification(metadata, result, context);
  expect(sendPending).toHaveBeenCalledWith(metadata, result, context);
  expect(send).not.toHaveBeenCalled();
  expect(context.client.channels.fetch).not.toHaveBeenCalled();
});

test.each([sendClassificationNotification, sendConfidenceBasedNotification])('invalid History scope is rejected before I/O (%#)', async notify => {
  const fetch = jest.fn();
  const context = { client: { channels: { fetch } }, channelId: '222222222222222222',
    config: { enabled: true, notify_on_classification: true, enable_corrections: true }, warnFn: jest.fn() };
  for (const classification_id of [undefined, 0, 9007199254740992, '9223372036854775808', '01', {}, [7]]) {
    expect(await notify({ title: 'Fixture' }, { classification_id, confidence: 90 }, context))
      .toEqual({ sent: false, reason: 'invalid_delivery_scope' });
  }
  expect(query).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(sendPending).not.toHaveBeenCalled();
});

test('confidence lookup and delegated pending notification use the checked original ID', async () => {
  const classificationId = '9223372036854775807';
  const result = { classification_id: classificationId, confidence: 60 };
  query.mockImplementationOnce(async () => {
    result.classification_id = '9223372036854775806';
    return { rows: [{ status: 'awaiting_decision', discord_message_id: null }] };
  });
  const metadata = { title: 'Pending fixture' };
  const context = { client: { channels: { fetch: jest.fn() } }, channelId: '222222222222222222',
    config: { enabled: true, notify_on_classification: true }, warnFn: jest.fn() };
  await sendConfidenceBasedNotification(metadata, result, context);
  expect(query).toHaveBeenCalledTimes(1);
  expect(query).toHaveBeenCalledWith(expect.stringContaining('FROM classification_history'), [classificationId]);
  expect(sendPending).toHaveBeenCalledWith(metadata, { ...result, classification_id: classificationId }, context);
});
