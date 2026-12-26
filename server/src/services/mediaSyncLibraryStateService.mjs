/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { mediaSyncDatabase as db } from './mediaSyncDatabaseScope.mjs';
import { createLogger } from '../utils/logger.mjs';
import { REQUEST_QUALITY_IDS } from '../utils/requestQuality.mjs';
import { ACTIVE_QUALITY_RULES_SQL } from './libraryTieRuleQuality.mjs';
import { SOURCE_CONFLICT_AUTHORITY_RETENTION_DAYS, sourceConflictAuthorityExclusionForMediaServerItem } from './sourceConflictAuthorityGuard.mjs';
import { HOLDS_TITLE_SQL, holdsTitleValues } from './titleHoldingLibraries.mjs';

const defaultLogger = createLogger('mediaSyncLibraryStateService');
const MAXIMUM_HOLDING_LIBRARIES = 64;

export class MediaSyncLibraryStateService {
  constructor(deps = {}) {
    this.db = deps.db || db;
    this.logger = deps.logger || defaultLogger;
  }

  /**
   * The item of the first library that holds the title, with `libraries`: every library that holds it, in the same
   * order. Active libraries come first, then the lower library ID, so the answer is always the same.
   */
  async findExistingMedia(tmdbId, mediaType) {
    try {
      const { rows } = await this.db.query(
        `SELECT item.*, l.name AS library_name
         FROM (
           SELECT DISTINCT ON (msi.library_id) msi.*
           FROM media_server_items msi
           WHERE ${HOLDS_TITLE_SQL}
           ORDER BY msi.library_id, msi.id
         ) item
         JOIN libraries l ON l.id = item.library_id
         ORDER BY l.is_active DESC NULLS LAST, l.id
         LIMIT ${MAXIMUM_HOLDING_LIBRARIES}`,
        holdsTitleValues(tmdbId, mediaType),
      );
      if (rows.length === 0) return null;

      return { ...rows[0], libraries: rows.map(({ library_id, library_name }) => ({ library_id, library_name })) };
    } catch (error) {
      this.logger.error('Error finding existing media', { tmdbId, error: error.message });
      return null;
    }
  }

  async getLibraryContext(tmdbId, metadata) {
    const existingItem = await this.findExistingMedia(tmdbId, metadata.media_type);

    if (!existingItem) {
      return null;
    }

    return {
      exists: true,
      library_id: existingItem.library_id,
      library_name: existingItem.library_name,
      title: existingItem.title,
      year: existingItem.year,
      added_at: existingItem.added_at,
      collections: existingItem.collections || [],
      tags: existingItem.tags || [],
    };
  }

  async reconcileAwaitingDecisions(libraryId) {
    try {
      this.logger.debug('Reconciling awaiting decisions with synced media', { libraryId });

      const reconciledResult = await this.db.query(`
        UPDATE classification_history ch
        SET 
          status = 'completed',
          library_id = msi.library_id,
          library_name = l.name,
          method = 'source_library',
          reason = 'Resolved via library placement',
          confidence = 100
        FROM media_server_items msi
        JOIN libraries l ON msi.library_id = l.id
        WHERE ch.tmdb_id = msi.tmdb_id
          AND ch.media_type = msi.media_type
          AND ch.status = 'awaiting_decision'
          AND msi.library_id = $1
          AND ${sourceConflictAuthorityExclusionForMediaServerItem('$2')}
          -- By this rule, a request for 4K goes to the other library of the pair, and waits until that one holds the title.
          AND NOT (COALESCE(ch.metadata #>> '{request,quality}' = '${REQUEST_QUALITY_IDS.UHD}', false) AND EXISTS (
            SELECT 1 FROM ${ACTIVE_QUALITY_RULES_SQL} AND tie_rule.chosen_library_id <> msi.library_id
              AND msi.library_id IN (tie_rule.first_library_id, tie_rule.second_library_id)))
        RETURNING ch.id, ch.tmdb_id, ch.media_type, ch.title, l.id as library_id, l.name as library_name
      `, [libraryId, SOURCE_CONFLICT_AUTHORITY_RETENTION_DAYS]);

      if (reconciledResult.rows.length > 0) {
        this.logger.info('Reconciled awaiting decisions', {
          libraryId,
          count: reconciledResult.rows.length,
          items: reconciledResult.rows.map((row) => ({ title: row.title, library: row.library_name })),
        });

      } else {
        this.logger.debug('No awaiting decisions to reconcile', { libraryId });
      }

      return reconciledResult.rows.length;
    } catch (error) {
      this.logger.error('Failed to reconcile awaiting decisions', {
        libraryId,
        error: error.message,
      });
      if (this.db.isOwned?.()) throw error;
      return 0;
    }
  }
}

export const mediaSyncLibraryStateService = new MediaSyncLibraryStateService();
