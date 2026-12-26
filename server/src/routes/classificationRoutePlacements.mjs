/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { markPlacementRight, PLACEMENTS_PER_PAGE, readAutomaticPlacements } from '../services/automaticPlacementReview.mjs';
import { PLACEMENT_STATES } from '../services/automaticPlacements.mjs';
import { classificationOutcomeService } from '../services/classificationOutcomeService.mjs';
import { canonicalDatabaseBigintId } from '../services/databaseIntegerValues.mjs';
import { ValidationError } from '../utils/appError.mjs';
import { asyncHandler } from '../utils/asyncHandler.mjs';

/** Absent and empty mean the same. A repeated parameter arrives as a list and is refused like any other wrong value. */
function readOptional(value, name, parse) {
  if (value === undefined || value === '') return undefined;
  const parsed = typeof value === 'string' ? parse(value) : null;
  if (parsed === null) throw new ValidationError(`Invalid ${name}`);
  return parsed;
}

const parseState = value => (PLACEMENT_STATES.includes(value) ? value : null);
const parseLimit = value => (/^\d{1,3}$/.test(value) && Number(value) >= 1 && Number(value) <= PLACEMENTS_PER_PAGE.most ? Number(value) : null);

function readActor(req) {
  const actor = req.user?.username || req.user?.email || req.user?.id || (req.apiKey?.id ? `api-key:${req.apiKey.id}` : 'operator');
  return String(actor).trim().slice(0, 100) || 'operator';
}

/** What Classifarr placed on its own, and marking such a placement right. Moving one is done by /reclassify. */
export function registerPlacementRoutes(router, { db, requireReadWrite, outcomeService = classificationOutcomeService }) {
  router.get('/automatic-placements', asyncHandler(async (req, res) => {
    const { state, before, limit } = req.query;
    res.set('Cache-Control', 'no-store');
    res.json(await readAutomaticPlacements(db, {
      state: readOptional(state, 'state', parseState),
      before: readOptional(before, 'before', canonicalDatabaseBigintId),
      limit: readOptional(limit, 'limit', parseLimit),
    }));
  }));

  router.post('/automatic-placements/:id/right', requireReadWrite, asyncHandler(async (req, res) => {
    const classificationId = canonicalDatabaseBigintId(req.params.id);
    if (classificationId === null) throw new ValidationError('Invalid classification id');
    res.json(await markPlacementRight(db, outcomeService, { classificationId, actor: readActor(req) }));
  }));
}
