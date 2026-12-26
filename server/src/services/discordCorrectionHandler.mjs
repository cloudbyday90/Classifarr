/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
import { EmbedBuilder } from 'discord.js';
import { setDeliveryFooter } from './discordDeliveryPayload.mjs';
import * as db from '../config/database.mjs';
import { createLogger } from '../utils/logger.mjs';
import { classificationOutcomeService } from './classificationOutcomeService.mjs';
import { persistDiscordCorrection } from './discordCorrectionPersistence.mjs';
import { routeAfterClarification } from './discordClarificationRouting.mjs';
import { reclassificationService } from './reclassificationService.mjs';
import { classificationMoveRevision } from './reclassificationMoveContract.mjs';
import { NOT_SENT_AFTER_STOPPED_MOVE_MESSAGE } from './reclassificationMoveRepository.mjs';
import {
  DISCORD_PENDING_ANSWER_ACTION_IDS,
  policyDiscordPendingAnswerIntakeService,
} from './policyDiscordPendingAnswerIntake.mjs';

const logger = createLogger('discordCorrectionHandler');

/** A failure to show the result must not look like a failed move, so it is only logged. */
async function showMoveResult(interaction, text, footer) {
  const embed = EmbedBuilder.from(interaction.message.embeds[0]).addFields({ name: 'Result', value: text, inline: false });
  const payload = { components: [], embeds: [setDeliveryFooter(embed, footer)] };
  try { await interaction.editReply(payload); }
  catch {
    // Discord accepts replies for 15 minutes; moving large files can take longer. The message itself stays editable.
    try { await interaction.message.edit(payload); }
    catch (error) { logger.warn('[Discord] Could not show the result of a move', { error: error.message }); }
  }
}

/** Moves a title that was already sent to Radarr/Sonarr. Completion saves the correction, never memory for the title. */
async function moveSentTitle({ classification, newLibraryName }, newLibraryId, interaction) {
  const { username } = interaction.user;
  try {
    await reclassificationService.executeReclassification({
      classificationId: classification.id, targetLibraryId: newLibraryId,
      correctedBy: `discord:${username}`.slice(0, 100),
      recording: { outcomeSource: 'discord_correction' },
      expectedRevision: classificationMoveRevision(classification),
    });
  } catch (error) {
    if (!error.code?.startsWith?.('move_')) throw error;
    logger.warn('Discord move not completed', { classificationId: classification.id, newLibraryId, reason: error.code });
    if (error.code === 'move_dependency_unavailable') {
      await showMoveResult(interaction, 'The move is being finished.', `\u23F3 Move requested by ${username}`);
      return;
    }
    // The text about a stopped move already says what can be done.
    const inClassifarr = error.code === 'move_classification_changed' ? 'do that' : 'record it without moving';
    const advice = error.recordOnly ? ` Open Classifarr to ${inClassifarr}.` : '';
    await interaction.followUp({ content: `Couldn't move it: ${error.message}${advice}`, ephemeral: true });
    return;
  }
  await showMoveResult(interaction, `Moved to ${newLibraryName} and recorded.`, `\u2705 Moved by ${username}`);
}

export async function processCorrection(classificationId, newLibraryId, interaction, binding) {
  try {
    await interaction.deferUpdate();

    let routingOutcome = { routed: false, reason: null, error: null };

    const persisted = await persistDiscordCorrection(db, classificationOutcomeService, {
      classificationId, newLibraryId, actor: interaction.user.username, binding,
    });
    if (persisted.message) {
      await interaction.followUp({ content: persisted.message, ephemeral: true });
      return;
    }
    if (persisted.move) {
      await moveSentTitle(persisted, newLibraryId, interaction);
      return;
    }
    const { classification, newLibraryName, outcomeRecord, recordOnly } = persisted;
    const originalLibraryId = classification.library_id;
    const pendingAnswerIntake = policyDiscordPendingAnswerIntakeService.build({
      classification,
      destination: {
        libraryId: newLibraryId,
        libraryName: newLibraryName,
      },
      actionId: DISCORD_PENDING_ANSWER_ACTION_IDS.CORRECT_DESTINATION,
      finalOutcomeRecorded: outcomeRecord.updated === true,
    });

    logger.info('Discord correction pending-answer intake evaluated', {
      classificationId,
      originalLibraryId,
      newLibraryId,
      statusId: pendingAnswerIntake.statusId,
      sourceStateId: pendingAnswerIntake.sourceStateId,
      sourceEventId: pendingAnswerIntake.learningIntake?.sourceEventId || null,
      guardDecisionId: pendingAnswerIntake.learningGuard?.learning?.decisionId || null,
      auditOk: pendingAnswerIntake.audit.ok,
      reasonCodes: pendingAnswerIntake.reasonCodes,
    });

    if (!recordOnly) {
      try {
        routingOutcome = await routeAfterClarification(classificationId);
      } catch (routeError) {
        routingOutcome = {
          routed: false,
          reason: 'exception',
          error: routeError.message,
        };
        logger.error('Error routing after correction:', routeError);
      }
    }

    let routingStatusText = routingOutcome.routed
      ? `\u2705 Routed to ${newLibraryName}`
      : `\u26A0\uFE0F Not routed (${routingOutcome.reason || 'routing_skipped'})`;
    if (recordOnly) {
      routingStatusText = `\u26A0\uFE0F ${NOT_SENT_AFTER_STOPPED_MOVE_MESSAGE}`;
    }

    await interaction.editReply({
      components: [],
      embeds: [
        setDeliveryFooter(EmbedBuilder.from(interaction.message.embeds[0])
          .addFields(
            {
              name: 'Corrected To',
              value: newLibraryName,
              inline: true,
            },
            {
              name: 'Routing',
              value: routingStatusText,
              inline: false,
            },
          ), `\u2705 Corrected by ${interaction.user.username}`),
      ],
    });

    if (!routingOutcome.routed && !recordOnly) {
      await interaction.followUp({
        content: `Correction saved but routing did not complete. Reason: \`${routingOutcome.reason || 'unknown'}\`${routingOutcome.error ? ` (${routingOutcome.error})` : ''}`,
        ephemeral: true,
      });
    }
  } catch (error) {
    logger.error('Error processing correction:', error);
    try {
      await interaction.followUp({
        content: 'Failed to process correction',
        ephemeral: true,
      });
    } catch (_replyErr) {
      logger.debug('[Discord] Could not send error reply for correction', { error: _replyErr.message });
    }
  }
}
