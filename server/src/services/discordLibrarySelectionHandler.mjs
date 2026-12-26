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
import { createLogger } from '../utils/logger.mjs';
import { createDiscordLibraryMenus, VERIFICATION_CORRECTION_PLACEHOLDER } from './discordLibrarySelectionControl.mjs';
import { getDiscordCompletedControlRefusal } from './discordCompletedControlAdmission.mjs';

const logger = createLogger('discordLibrarySelectionHandler');

export async function showLibrarySelection(classificationId, interaction, binding) {
  try {
    await interaction.deferUpdate();

    const result = await db.withTransaction(async client => {
      const { rows: [classification] } = await client.query(
        'SELECT id, status, discord_message_id, media_type, library_id FROM classification_history WHERE id = $1 FOR SHARE',
        [classificationId],
      );
      if (!classification) return { message: 'Classification not found' };
      const refusal = await getDiscordCompletedControlRefusal(client, classification, binding);
      if (refusal) return { message: refusal };
      const { rows } = await client.query(
        `SELECT id, name, media_type FROM libraries
         WHERE media_type = $1 AND is_active = true AND id IS DISTINCT FROM $2 ORDER BY name, id`,
        [classification.media_type, classification.library_id],
      );
      return rows.length ? { libraries: rows } : { message: 'There is no other active library for this title.' };
    });
    if (result.message) {
      await interaction.followUp({ content: result.message, ephemeral: true });
      return;
    }

    const { rows, omitted } = createDiscordLibraryMenus(classificationId, result.libraries,
      { placeholder: VERIFICATION_CORRECTION_PLACEHOLDER });
    await interaction.editReply({ components: rows });
    if (omitted > 0) {
      await interaction.followUp({
        content: `Libraries that do not fit in this message: ${omitted}. Open Classifarr to choose one of them.`,
        ephemeral: true,
      });
    }
  } catch (error) {
    logger.error('Error showing library selection:', error);
    try {
      await interaction.followUp({
        content: 'Failed to show options',
        ephemeral: true,
      });
    } catch (_replyErr) {
      logger.debug('[Discord] Could not send error reply for library selection', { error: _replyErr.message });
    }
  }
}
