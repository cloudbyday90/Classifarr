/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: licensed under GPL-3.0
 * See LICENSE file for details.
 */
import * as defaultDb from '../config/database.mjs';
import { createLogger } from '../utils/logger.mjs';
import { latestOperatorLibrarySql } from './classificationEvidenceQueries.mjs';

const logger = createLogger('classificationLearnedCorrectionsService');

export class ClassificationLearnedCorrectionsService {
  constructor(deps = {}) {
    this.db = deps.db || defaultDb;
    this.logger = deps.logger || logger;
  }

  async checkLearnedCorrections(tmdbId, mediaType) {
    if (!tmdbId) return null;

    try {
      const result = await this.db.query(
        `SELECT corrected_library_id, corrected_by, title, created_at, user_note
         FROM learned_corrections
         WHERE tmdb_id = $1 AND media_type = $2
           AND corrected_library_id = ${latestOperatorLibrarySql('learned_corrections', { library: 'corrected_library_id', savedAt: 'created_at' })}
           AND NOT EXISTS (
             SELECT 1 FROM classification_evidence newer
              WHERE newer.scope = 'item_exact'
                AND newer.tmdb_id = learned_corrections.tmdb_id
                AND newer.media_type = learned_corrections.media_type
                AND newer.status = 'active'
                AND newer.provenance = 'human_confirmed'
                AND newer.updated_at > learned_corrections.created_at)
         ORDER BY created_at DESC LIMIT 1`,
        [tmdbId, mediaType]
      );

      if (result.rows.length > 0) {
        this.logger.info('Found learned correction', {
          tmdbId,
          mediaType,
          correctedLibraryId: result.rows[0].corrected_library_id,
        });
      }

      return result.rows[0] || null;
    } catch (error) {
      this.logger.warn('Failed to check learned corrections', { error: error.message });
      return null;
    }
  }
}

export const classificationLearnedCorrectionsService = new ClassificationLearnedCorrectionsService();
