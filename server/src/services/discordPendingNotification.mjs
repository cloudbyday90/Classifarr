/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} from 'discord.js';
import * as db from '../config/database.mjs';
import { discordDelivery } from './discordDelivery.mjs';
import { normalizeDatabaseBigintId } from './databaseIntegerValues.mjs';
import {
  formatDisplayPercent,
  getColorForConfidence,
  getMediaTypeEmoji,
  safeParseJson,
} from './discordNotificationBuilder.mjs';
import { HELD_PLACEMENT_SOURCE, TIE_RULE_SUGGESTION } from './heldPlacementRecommendation.mjs';
import { EXCLUDED_LIBRARY_REASON_IDS, readContentsCandidates } from './libraryContentsCandidates.mjs';
import { buildPlacementQuestionReason, readLibraryNames } from './placementQuestionContents.mjs';
import { QUESTION_HOLD_IDS } from './placementQuestionReason.mjs';
import {
  POLICY_RUNTIME_QUESTION_ANSWER_ACTION_IDS,
  buildPolicyRuntimeQuestionAnswerContract,
  getPolicyRuntimeQuestionAnswerActionCode,
} from './policyRuntimeQuestionAnswerContract.mjs';

const MAX_BUTTONS_PER_ROW = 5;
const MAX_FIELD_VALUE_LENGTH = 1024;
const VALID_MENTION_TYPES = new Set(['user', 'role']);

function truncateText(value, maxLength) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, Math.max(0, maxLength - 3))}...`;
}

function normalizePolicyQuestion(policyQuestion) {
  if (!policyQuestion) {
    return null;
  }
  if (typeof policyQuestion === 'string') {
    return safeParseJson(policyQuestion);
  }
  return typeof policyQuestion === 'object' ? policyQuestion : null;
}

function buildPendingDecisionAnswerContract(metadata, result, classificationId) {
  const question = normalizePolicyQuestion(result?.policy_question || result?.clarification);

  return buildPolicyRuntimeQuestionAnswerContract({
    classification: {
      id: classificationId,
      title: metadata?.title,
      year: metadata?.year,
      media_type: metadata?.media_type,
      tmdb_id: metadata?.tmdb_id,
      metadata,
      method: result?.method,
      confidence: result?.confidence,
      reason: result?.reason,
    },
    question,
  });
}

/**
 * What the question suggests, as it was saved: the library that a held title was meant for, or the one that a rule for
 * two libraries chooses. An answer is checked against it, so the message must not go by an older state.
 */
function withSavedSuggestion(metadata, { held_recommendation: held, contents_decision: decision } = {}) {
  if (!held && !decision) return metadata;
  return { ...metadata, classification_details: { ...metadata?.classification_details, ...(held && { held_recommendation: held }), ...(decision && { contents_decision: decision }) } };
}

/** These name the library that was chosen, which the question need not offer. */
const PAUSE_HOLDS = new Set([QUESTION_HOLD_IDS.LIBRARY_PAUSED, QUESTION_HOLD_IDS.PLACEMENT_PAUSE_UNKNOWN]);

/**
 * The reason that the app shows for the same question at this moment. The comparison with the libraries has not been
 * made yet, and the libraries that were skipped for an unreadable limit are read from the decision itself, because
 * their record is still being saved. Without a reason the message is sent with the text of the decision.
 */
async function readPendingReason(metadata, result, answerContract, { routing, destination_decision: decision } = {}) {
  try {
    const excluded = readContentsCandidates(result, metadata).excluded ?? [];
    const details = { ...metadata?.classification_details, ...(routing ? { routing } : {}), ...(decision ? { destination_decision: decision } : {}) };
    const namesOthers = PAUSE_HOLDS.has(routing) || excluded.some(({ reason }) => reason === EXCLUDED_LIBRARY_REASON_IDS.HARD_LIMIT_UNKNOWN);
    return buildPlacementQuestionReason({
      classification: { method: result?.method, pending_reason: result?.pending_reason, metadata: { classification_details: details } },
      answerContract, contents: { request: { excluded } }, libraryNames: namesOthers ? await readLibraryNames(db) : undefined,
    });
  } catch { return null; }
}

function buildPendingDecisionComponents(answerContract) {
  const confirmAction = answerContract?.allowed_actions?.find(
    action => action.id === POLICY_RUNTIME_QUESTION_ANSWER_ACTION_IDS.CONFIRM_DESTINATION,
  );
  const actionCode = getPolicyRuntimeQuestionAnswerActionCode(
    POLICY_RUNTIME_QUESTION_ANSWER_ACTION_IDS.CONFIRM_DESTINATION,
  );

  if (!answerContract || confirmAction?.available !== true || !actionCode) {
    return [];
  }

  const buttons = answerContract.candidate_destinations
    .slice(0, MAX_BUTTONS_PER_ROW)
    .map((destination) => {
      const customId = [
        'ai',
        'answer',
        answerContract.candidate_item.classification_id,
        actionCode,
        destination.library_id,
        answerContract.fingerprint,
      ].join('_');
      if (customId.length > 100) return null;

      return new ButtonBuilder()
        .setCustomId(customId)
        .setLabel(truncateText(`Resolve in ${destination.library_name}`, 80))
        .setStyle(destination.library_id === answerContract.recommendation?.leading_destination?.library_id ||
          answerContract.question.type === 'native_runtime_question' && answerContract.candidate_destinations.length === 1
          ? ButtonStyle.Success : ButtonStyle.Secondary);
    })
    .filter(Boolean);

  return buttons.length > 0 ? [new ActionRowBuilder().addComponents(buttons)] : [];
}

function describeChoice({ leading_destination: leading, source, why_not_automatic: reason }) {
  if (!leading) return 'Choose a destination for this item.';
  if (reason?.reason_id === TIE_RULE_SUGGESTION) return `Your rule chooses ${leading.library_name}. Confirm it or choose a different destination.`;
  return source === HELD_PLACEMENT_SOURCE
    ? `Classifarr was going to place this in ${leading.library_name}. Confirm it or choose a different destination.`
    : `Confirm ${leading.library_name} or choose a different destination.`;
}

function buildPendingDecisionEmbed(metadata = {}, result = {}, answerContract, questionReason = null) {
  const question = normalizePolicyQuestion(result.policy_question || result.clarification);
  const title = typeof metadata.title === 'string' && metadata.title.trim()
    ? metadata.title.trim()
    : 'Unknown title';
  const mediaType = metadata.media_type === 'tv' ? 'tv' : 'movie';
  const policyDestination = answerContract?.recommendation?.policy_destination;
  const confidence = answerContract?.recommendation ? policyDestination?.evidence_score ?? null :
    Number.isFinite(Number(result.confidence)) ? Number(result.confidence) : null;
  const reason = result.pending_reason || result.reason || 'Manual review required';

  const hasInvalidQuestion = Boolean(question) && !answerContract;

  const embed = new EmbedBuilder()
    .setTitle(`${getMediaTypeEmoji(mediaType)} Pending classification: ${title} (${metadata.year || 'N/A'})`)
    .setDescription(answerContract
      ? 'Choose a server-validated destination. This resolves only the current item and cannot update future policy learning.'
      : hasInvalidQuestion
        ? 'This policy question cannot be safely displayed. Retry Classification in Classifarr to refresh it from the current policy state.'
        : 'A classification needs an operator decision in Classifarr.')
    .setColor(confidence === null ? 0xf59e0b : getColorForConfidence(confidence))
    .setTimestamp();

  const fields = [
    {
      name: 'Media Type',
      value: mediaType === 'movie' ? 'Movie' : 'TV Show',
      inline: true,
    },
    {
      name: 'Status',
      value: 'Needs attention',
      inline: true,
    },
  ];

  if (confidence !== null) {
    fields.push({
      name: policyDestination ? `Policy score: ${policyDestination.library_name}` : 'Confidence',
      value: formatDisplayPercent(confidence) || `${confidence}%`,
      inline: true,
    });
  }

  if (reason) {
    fields.push({
      name: 'Reason',
      value: truncateText(questionReason?.headline || answerContract?.recommendation?.why_not_automatic?.message || reason, MAX_FIELD_VALUE_LENGTH),
      inline: false,
    });
  }

  if (answerContract?.question?.text) {
    fields.push({
      name: 'Question',
      value: truncateText(answerContract.recommendation
        ? describeChoice(answerContract.recommendation)
        : answerContract.question.text, MAX_FIELD_VALUE_LENGTH),
      inline: false,
    });
  }

  if (answerContract?.candidate_destinations?.length) {
    if (answerContract.recommendation?.advisory_destination) {
      fields.push({ name: 'AI comparison (advisory)', value: answerContract.recommendation.advisory_destination.library_name, inline: false });
    }
    fields.push(
      {
        name: 'Candidate destinations',
        value: truncateText(
          answerContract.candidate_destinations.map(destination => destination.library_name).join(', '),
          MAX_FIELD_VALUE_LENGTH,
        ),
        inline: true,
      },
      {
        name: 'Another destination',
        value: 'Choose another active library in Classifarr when none of these candidates is correct.',
        inline: false,
      },
    );
  }

  embed.addFields(fields);

  if (metadata.poster_path) {
    embed.setThumbnail(`https://image.tmdb.org/t/p/w200${metadata.poster_path}`);
  }

  return embed;
}

function buildPendingMentionPayload(config = {}) {
  const contentParts = [];
  const allowedMentions = {
    parse: [],
    users: [],
    roles: [],
  };

  if (config.pending_mention_here === true) {
    contentParts.push('@here');
    allowedMentions.parse.push('everyone');
  }

  const mentionType = typeof config.pending_mention_type === 'string'
    ? config.pending_mention_type.trim().toLowerCase()
    : 'none';
  const targetId = typeof config.pending_mention_target_id === 'string'
    ? config.pending_mention_target_id.trim()
    : '';

  if (VALID_MENTION_TYPES.has(mentionType) && /^\d{5,32}$/.test(targetId)) {
    if (mentionType === 'user') {
      contentParts.push(`<@${targetId}>`);
      allowedMentions.users.push(targetId);
    } else {
      contentParts.push(`<@&${targetId}>`);
      allowedMentions.roles.push(targetId);
    }
  }

  if (contentParts.length === 0) {
    return {};
  }

  return {
    content: contentParts.join(' '),
    allowedMentions,
  };
}

export async function sendPendingDecisionNotification(
  metadata,
  result,
  {
    client,
    channelId,
    config,
    warnFn,
  },
) {
  try {
    if (!config?.enabled || config.notify_on_pending_items === false) {
      return { sent: false, reason: 'disabled' };
    }

    const classificationId = normalizeDatabaseBigintId(result?.classification_id);
    if (classificationId === null) {
      return { sent: false, reason: 'missing_classification_id' };
    }

    const existing = await db.query(
      `SELECT discord_message_id, metadata #>> '{classification_details,routing}' AS routing,
         metadata #> '{classification_details,destination_decision}' AS destination_decision,
         metadata #> '{classification_details,held_recommendation}' AS held_recommendation,
         metadata #> '{classification_details,contents_decision}' AS contents_decision
       FROM classification_history WHERE id = $1 LIMIT 1`,
      [classificationId],
    );
    if (existing.rows[0]?.discord_message_id) {
      return { sent: false, reason: 'already_notified' };
    }

    const channel = await client.channels.fetch(channelId);
    if (!channel) {
      warnFn({
        category: 'channel_not_found',
        message: 'Discord pending-item notification skipped because the configured channel was not found',
        metadata: { channelId },
        dedupeSignature: `pending:${channelId || 'missing'}`,
      });
      return { sent: false, reason: 'channel_not_found' };
    }

    const savedMetadata = withSavedSuggestion(metadata, existing.rows[0]);
    const answerContract = buildPendingDecisionAnswerContract(savedMetadata, result, classificationId);
    const questionReason = await readPendingReason(savedMetadata, result, answerContract, existing.rows[0]);
    const embed = buildPendingDecisionEmbed(metadata, result, answerContract, questionReason);
    const components = buildPendingDecisionComponents(answerContract);

    const mentionPayload = buildPendingMentionPayload(config);
    return await discordDelivery.send({
      classificationId, kind: 'pending',
      client, channelId, config, channel, warnFn,
      payload: { ...mentionPayload, embeds: [embed], components },
    });
  } catch {
    warnFn({
      category: 'pending_notification_send_failed',
      message: 'Discord pending-item notification failed to send',
      metadata: {
        error: 'notification_preparation_failed',
        classificationId: result?.classification_id || null,
      },
      dedupeSignature: 'notification_preparation_failed:pending',
    });
    return { sent: false, reason: 'send_failed', error: 'notification_preparation_failed' };
  }
}
