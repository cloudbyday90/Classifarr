/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { rateLimit } from 'express-rate-limit';
import { libraryObservationHealthLimiterConfig } from '../config/rateLimits.mjs';
import { PLACEMENT_PAUSE_LIMIT, readPlacementPauses, resumeAutomaticPlacement } from '../services/automaticPlacementPause.mjs';
import { parseCanonicalDatabaseInt32Id } from '../services/databaseIntegerValues.mjs';
import { ForbiddenError, ValidationError } from '../utils/appError.mjs';
import { asyncHandler } from '../utils/asyncHandler.mjs';

const limitTo = max => rateLimit({ ...libraryObservationHealthLimiterConfig, max,
  message: { error: 'Too many requests about paused libraries, please try again later' } });
const toEntry = (library, { paused, corrected, placements, resumedAt }) => ({ library_id: library.id, library_name: library.name, media_type: library.media_type,
  paused, corrected, placements, resumed_at: resumedAt?.toISOString() ?? null });

function requireAdministratorSession(req, _res, next) {
  if (req.apiKey || req.headers['x-api-key'] !== undefined || req.user?.role !== 'admin' ||
    req.user?.type !== 'access' || req.user?.token_use) throw new ForbiddenError('An administrator access session is required');
  next();
}

/** Register before the routes for a single library: `/:id` would take `placement-pauses` for a library ID. */
export function registerPlacementPauseRoutes(router, { db, logger = null }) {
  const noStore = (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };

  router.get('/placement-pauses', noStore, limitTo(120), asyncHandler(async (_req, res) => {
    const { rows: libraries } = await db.query('SELECT id, name, media_type FROM libraries ORDER BY lower(name), id');
    const pauses = await readPlacementPauses(db, { libraryIds: libraries.map(({ id }) => id) });
    res.json({ version: 'placement_pauses.v1', limit: PLACEMENT_PAUSE_LIMIT, libraries: libraries
      // One that was resumed had placements, although none of them counts any more.
      .filter(({ id }) => pauses.get(id)?.placements > 0 || pauses.get(id)?.resumedAt)
      .map(library => toEntry(library, pauses.get(library.id))) });
  }));

  router.post('/:id/placement-pause/resume', noStore, requireAdministratorSession, limitTo(30), asyncHandler(async (req, res) => {
    const libraryId = parseCanonicalDatabaseInt32Id(req.params.id);
    if (libraryId === null) throw new ValidationError('Invalid library ID');
    const { library, pause, resumed } = await resumeAutomaticPlacement(db, { libraryId, actorId: req.user.id });
    if (resumed) logger?.info('Automatic placement into a library was resumed', { libraryId, userId: req.user.id });
    res.json(toEntry(library, pause));
  }));
}
