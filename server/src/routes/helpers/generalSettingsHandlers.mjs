/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: licensed under GPL-3.0
 * See LICENSE file for details.
 */

import { asyncHandler } from '../../utils/asyncHandler.mjs';
import { ValidationError } from '../../utils/appError.mjs';
import { sendData, sendSuccess } from '../../utils/responseHelpers.mjs';
import { CLASSIFICATION_ROUTE_SAFETY_GATE_IDS } from '../../services/classificationRouteSafetyGate.mjs';
import { ALREADY_PLACED_METHODS } from '../../services/rememberedPlacementReceipt.mjs';
import { readContentCategoryReport } from '../../services/contentCategoryReport.mjs';
import {
  parseSubmittedContentCategorySettings,
  readContentCategorySettings,
  saveContentCategorySettings,
} from '../../services/contentCategorySettings.mjs';
import {
  buildAllSettingsResponse,
  buildCategorySettingsResponse,
  buildCategorySettingsUpdateEntries,
  buildGeneralSettingsUpdateEntries,
  normalizeGeneralSettingsCategory,
  normalizeGeneralSettingsUpdateRequest,
} from './generalSettingsSupport.mjs';

function requireGeneralSettingsUpdateBody(body) {
  const normalizedRequest = normalizeGeneralSettingsUpdateRequest(body);
  if (normalizedRequest.errorResponse) {
    throw new ValidationError(normalizedRequest.errorResponse.body.error);
  }

  return normalizedRequest.payload;
}

function requireGeneralSettingsCategory(rawCategory) {
  const normalizedCategory = normalizeGeneralSettingsCategory(rawCategory);
  if (normalizedCategory.errorResponse) {
    throw new ValidationError(normalizedCategory.errorResponse.body.error);
  }

  return normalizedCategory.payload.category;
}

const PLACEMENT_CONFIRMATION_KEY = 'require_all_confirmations';
const HELD_BACK_WINDOW_DAYS = 30;

// A placement counts as held back when asking first was the only thing that stopped it: either the
// saved safety check names nothing else, or the setting stopped it at the moment of sending.
// A decision replaced by a newer one for the same title is counted once, as the newer one.
const HELD_BACK_PLACEMENTS_SQL = `
  SELECT COUNT(*)::int AS held_back
  FROM classification_history
  WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day')
    AND clarification_status IS DISTINCT FROM 'superseded'
    AND (
      (metadata #>> '{classification_details,route_safety,primary_gate,id}' = $2
        AND metadata #> '{classification_details,route_safety,blocking_gates,1}' IS NULL)
      OR (metadata #>> '{classification_details,routing}' = 'confirmation_required'
        AND NOT (method = ANY($3::text[])))
    )`;

async function readPlacementConfirmation(db) {
  const setting = await db.query('SELECT value FROM settings WHERE key = $1', [PLACEMENT_CONFIRMATION_KEY]);
  const heldBack = await db.query(HELD_BACK_PLACEMENTS_SQL, [
    HELD_BACK_WINDOW_DAYS,
    CLASSIFICATION_ROUTE_SAFETY_GATE_IDS.ADMINISTRATIVE_CONFIRMATION_REQUIRED,
    ALREADY_PLACED_METHODS,
  ]);

  return {
    enabled: setting.rows[0]?.value === 'true',
    held_back_count: heldBack.rows[0].held_back,
    held_back_window_days: HELD_BACK_WINDOW_DAYS,
  };
}

export function createGeneralSettingsHandlers({ db, runtimeSettings }) {
  return {
    getPlacementConfirmation: asyncHandler(async (_req, res) => {
      res.set('Cache-Control', 'no-store');
      return sendData(res, await readPlacementConfirmation(db));
    }),

    updatePlacementConfirmation: asyncHandler(async (req, res) => {
      const { enabled } = requireGeneralSettingsUpdateBody(req.body);
      if (typeof enabled !== 'boolean') {
        throw new ValidationError('enabled must be true or false');
      }

      await db.query(
        `INSERT INTO settings (key, value) VALUES ($1, $2)
           ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
        [PLACEMENT_CONFIRMATION_KEY, String(enabled)]
      );
      await runtimeSettings.refreshFromDatabase();
      return sendData(res, await readPlacementConfirmation(db));
    }),

    getContentCategorySettings: asyncHandler(async (_req, res) => {
      res.set('Cache-Control', 'no-store');
      return sendData(res, await readContentCategorySettings(db));
    }),

    updateContentCategorySettings: asyncHandler(async (req, res) => {
      const submitted = parseSubmittedContentCategorySettings(requireGeneralSettingsUpdateBody(req.body));
      await db.withTransaction((client) => saveContentCategorySettings(client, submitted, {
        userId: req.user?.id,
        ipAddress: req.ip,
      }));
      return sendData(res, await readContentCategorySettings(db));
    }),

    getContentCategoryReport: asyncHandler(async (_req, res) => {
      res.set('Cache-Control', 'no-store');
      return sendData(res, await readContentCategoryReport(db));
    }),

    getAllSettings: asyncHandler(async (_req, res) => {
      const result = await db.query('SELECT * FROM settings ORDER BY key');
      return sendData(res, buildAllSettingsResponse(result.rows));
    }),

    updateAllSettings: asyncHandler(async (req, res) => {
      const payload = requireGeneralSettingsUpdateBody(req.body);
      const updateEntries = buildGeneralSettingsUpdateEntries(payload);

      await db.withTransaction(async (client) => {
        for (const { key, value } of updateEntries) {
          await client.query(
            `INSERT INTO settings (key, value) VALUES ($1, $2)
               ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
            [key, value]
          );
        }
      });

      await runtimeSettings.refreshFromDatabase();
      return sendSuccess(res);
    }),

    getCategorySettings: asyncHandler(async (req, res) => {
      const category = requireGeneralSettingsCategory(req.params.name);

      const result = await db.query(
        'SELECT key, value FROM settings WHERE key LIKE $1 ORDER BY key',
        [`${category}_%`]
      );

      return sendData(res, buildCategorySettingsResponse(category, result.rows));
    }),

    updateCategorySettings: asyncHandler(async (req, res) => {
      const category = requireGeneralSettingsCategory(req.params.name);
      const payload = requireGeneralSettingsUpdateBody(req.body);
      const updateEntries = buildCategorySettingsUpdateEntries(category, payload);

      await db.withTransaction(async (client) => {
        for (const { fullKey, serializedValue } of updateEntries) {
          await client.query(
            `INSERT INTO settings (key, value) VALUES ($1, $2)
               ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
            [fullKey, serializedValue]
          );
        }
      });

      await runtimeSettings.refreshFromDatabase();
      return sendSuccess(res, { category, updated: updateEntries.length });
    }),
  };
}
