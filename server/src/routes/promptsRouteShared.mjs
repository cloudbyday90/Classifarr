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

import { projectPromptClassification } from '../services/promptClassificationProjection.mjs';
import { normalizeDatabaseBigintId } from '../services/databaseIntegerValues.mjs';
import { asyncHandler } from '../utils/asyncHandler.mjs';
import { sendError } from '../utils/responseHelpers.mjs';
import { NotFoundError, ValidationError } from '../utils/appError.mjs';

function requirePromptHistoryId(value) {
  const id = normalizeDatabaseBigintId(value);
  if (id === null) throw new ValidationError('Invalid prompt ID');
  return id;
}

// The prompt queue read a History status that no longer exists. Retired endpoints answer at
// their existing URLs with a fixed code; no redirect, no lookup and no request validation.
function retiredPromptQueue(_req, res) {
  res.set('Cache-Control', 'no-store');
  return sendError(res, 'This prompt queue endpoint is retired. Open the Classifarr Command Center to review items that need a decision.', 410, {
    code: 'prompt_queue_retired',
  });
}

export function createPromptsRouter({ express, db, promptBuilder, requireAdmin }) {
  const router = express.Router();

  // Registered before '/:id' so these paths never reach the History read.
  router.get('/batch', retiredPromptQueue);
  router.get('/pending', retiredPromptQueue);

  // A read-only explanation of any History row; kept as a historical read.
  router.get('/:id', asyncHandler(async (req, res) => {
    const id = requirePromptHistoryId(req.params.id);

    const result = await db.query(
      `
          SELECT 
              ch.id,
              ch.tmdb_id,
              ch.media_type,
              ch.title,
              ch.year,
              ch.metadata,
              ch.confidence,
              ch.pending_reason,
              ch.created_at AT TIME ZONE 'UTC' AS created_at,
              ch.method AS classification_method
          FROM classification_history ch
          WHERE ch.id = $1
        `,
      [id]
    );

    if (result.rows.length === 0) {
      throw new NotFoundError('Prompt not found');
    }

    const item = result.rows[0];
    const { metadata, evaluation: evaluationResult } = projectPromptClassification(item);

    const prompt = await promptBuilder.buildPrompt(
      {
        title: item.title,
        year: item.year,
        media_type: item.media_type,
        tmdb_id: item.tmdb_id,
        ...metadata,
      },
      evaluationResult
    );

    return res.json({
      success: true,
      data: {
        id: item.id,
        prompt,
        createdAt: item.created_at,
      },
    });
  }));

  router.post('/:id/respond', requireAdmin, (_req, res) => {
    res.set('Cache-Control', 'no-store');
    return sendError(res, 'This prompt response endpoint is retired. Open the Classifarr Command Center to review the item.', 410, {
      code: 'prompt_response_retired',
    });
  });

  return router;
}
