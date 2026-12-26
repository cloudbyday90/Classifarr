/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
import * as db from '../config/database.mjs';
import { discordDelivery } from './discordDelivery.mjs';
import { createLogger } from '../utils/logger.mjs';
import { clarificationService } from './clarificationService.mjs';
import { createTieredComponents } from './discordNotificationComponents.mjs';
import { createTieredEmbed } from './discordTieredEmbedBuilder.mjs';
import { sendPendingDecisionNotification } from './discordPendingNotification.mjs';
import { normalizeDatabaseBigintId } from './databaseIntegerValues.mjs';

const logger = createLogger('discordConfidenceNotification');

const PLACED_AUTOMATICALLY = Object.freeze({
  tier: 'auto', action: 'auto_route', description: 'Choose "Wrong library" to move it.',
});

/** Confidence says how sure the scoring is, not whether the title was sent. Only a real placement is announced as one. */
function asConfirmation(tier, status) {
  if (tier?.tier !== 'auto') return tier;
  return { ...tier, tier: 'verify', action: 'verify_buttons',
    description: status === 'routed' ? 'Already sent to this library.' : 'High confidence.' };
}

export async function sendConfidenceBasedNotification(
  metadata,
  result,
  {
    client,
    channelId,
    config,
    sendClassificationNotification,
    warnFn,
  },
) {
  const classificationId = normalizeDatabaseBigintId(result?.classification_id);
  logger.info('[Discord] Notification attempt', {
    title: metadata.title,
    confidence: result?.confidence,
    classificationId,
  });

  try {
    logger.info('[Discord] Config check', {
      enabled: config.enabled,
      notify_on_classification: config.notify_on_classification,
      bot_token_present: !!config.bot_token,
      channel_id_present: !!config.channel_id,
    });

    if (!config.enabled) {
      logger.info(
        '[Discord] Notifications disabled via enabled flag - skipping',
        {
          enabled: config.enabled,
        },
      );
      return;
    }

    if (!config.notify_on_classification) {
      logger.info('[Discord] Notifications disabled in config - skipping');
      return;
    }
    if (classificationId === null) return { sent: false, reason: 'invalid_delivery_scope' };
    const notificationResult = { ...result, classification_id: classificationId };

    if (result?.needs_clarification && metadata?.classification_details &&
        Object.hasOwn(metadata.classification_details, 'current_policy_review')) {
      return sendPendingDecisionNotification(metadata, notificationResult, { client, channelId, config, warnFn });
    }

    const existingNotification = await db.query(
      'SELECT status, discord_message_id FROM classification_history WHERE id = $1 LIMIT 1',
      [classificationId],
    );
    const existingRow = existingNotification.rows[0];
    if (existingRow?.status === 'awaiting_decision') {
      if (!existingRow.discord_message_id) {
        return sendPendingDecisionNotification(metadata, notificationResult, { client, channelId, config, warnFn });
      }
      logger.debug('[Discord] Confidence notification skipped because pending notification already exists', {
        classificationId,
        messageId: existingRow.discord_message_id,
      });
      return;
    }

    const placedAutomatically = result?.placed_automatically === true;
    // The setting asks before a placement. This title is already placed.
    const requireAllConfirmations = !placedAutomatically &&
      await clarificationService.isRequireAllConfirmationsEnabled();

    let policyThresholds = null;
    const ranked = result?.policyResult?.ranked || [];
    const libraryId = result?.library?.id;
    if (Array.isArray(ranked) && ranked.length > 0 && libraryId) {
      const row = ranked.find((r) => r && r.library_id === libraryId);
      if (
        row &&
        typeof row.auto_classify_threshold === 'number' &&
        typeof row.prompt_threshold === 'number'
      ) {
        policyThresholds = {
          auto_classify_threshold: row.auto_classify_threshold,
          prompt_threshold: row.prompt_threshold,
        };
      }
    }

    const tier = placedAutomatically ? PLACED_AUTOMATICALLY : asConfirmation(
      clarificationService.getTierFromPolicyThresholds(
        result.confidence,
        policyThresholds,
        requireAllConfirmations,
      ) || (await clarificationService.getTierForConfidence(result.confidence)),
      existingRow?.status,
    );

    logger.info('[Discord] Tier lookup result', {
      confidence: result.confidence,
      tier: tier ? tier.tier : 'null',
      action: tier ? tier.action : 'null',
      policyThresholds: policyThresholds || 'none',
    });

    if (!tier) {
      logger.warn(
        '[Discord] No tier found, falling back to standard notification',
        {
          confidence: result.confidence,
        },
      );
      return sendClassificationNotification(metadata, notificationResult);
    }

    const channel = await client.channels.fetch(channelId);
    if (!channel) {
      warnFn({
        category: 'channel_not_found',
        message: 'Discord confidence-based notification skipped because the configured channel was not found',
        metadata: {
          channelId,
        },
        dedupeSignature: `confidence:${channelId || 'missing'}`,
      });
      return;
    }

    const hasClarification = !placedAutomatically &&
      result.needs_clarification && result.clarification;

    logger.info('[Discord] Creating notification', {
      tier: tier.tier,
      hasClarification,
      requireAllConfirmations,
    });

    const embed = await createTieredEmbed(
      metadata,
      result,
      tier,
      requireAllConfirmations,
      hasClarification,
    );

    const components = hasClarification ? [] : createTieredComponents(
      classificationId, result.libraries, tier, requireAllConfirmations,
    );

    const status = hasClarification ? 'awaiting_clarification' : tier.action;
    return await discordDelivery.send({
      classificationId, kind: 'confidence', clarificationStatus: status,
      client, channelId, config, channel, warnFn,
      payload: { embeds: [embed], components },
    });
  } catch {
    warnFn({
      category: 'notification_send_failed',
      message: 'Discord confidence-based notification failed to send',
      metadata: {
        error: 'notification_preparation_failed',
        confidence: result?.confidence,
        classificationId,
      },
      dedupeSignature: 'notification_preparation_failed:confidence',
    });
  }
}
