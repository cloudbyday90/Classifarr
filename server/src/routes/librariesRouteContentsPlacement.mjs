/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { rateLimit } from 'express-rate-limit';
import { libraryObservationHealthLimiterConfig } from '../config/rateLimits.mjs';
import { requireAdministratorSession } from '../middleware/administratorSession.mjs';
import { enablePassingContentsPlacement, readContentsPlacementEntries, setContentsPlacement } from '../services/contentsPlacementSwitch.mjs';
import { parseCanonicalDatabaseInt32Id } from '../services/databaseIntegerValues.mjs';
import { ValidationError } from '../utils/appError.mjs';
import { asyncHandler } from '../utils/asyncHandler.mjs';

const MAXIMUM_LISTED = 200;

const limitTo = max => rateLimit({ ...libraryObservationHealthLimiterConfig, max,
  message: { error: 'Too many requests about placement from library contents, please try again later' } });

function readLibraryIds(value) {
  const ids = Array.isArray(value) && value.length > 0 && value.length <= MAXIMUM_LISTED ? value.map(parseCanonicalDatabaseInt32Id) : [null];
  if (ids.includes(null)) throw new ValidationError(`libraryIds must be a list of 1 to ${MAXIMUM_LISTED} library IDs`);
  return ids;
}

/** Register before the routes for a single library: `/:id` would take `contents-placement` for a library ID. */
export function registerContentsPlacementRoutes(router, { db, logger = null, readTieRules = undefined }) {
  const noStore = (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };

  router.get('/contents-placement', noStore, requireAdministratorSession, limitTo(120), asyncHandler(async (_req, res) => {
    res.json({ libraries: await readContentsPlacementEntries(db, { readTieRules }) });
  }));

  router.post('/contents-placement/enable-passing', noStore, requireAdministratorSession, limitTo(30), asyncHandler(async (req, res) => {
    const { enabled, skipped, changed } = await enablePassingContentsPlacement(db, { libraryIds: readLibraryIds(req.body?.libraryIds),
      actorId: req.user.id, readTieRules });
    if (changed.length > 0) logger?.info('Placement from library contents was turned on', { libraryIds: changed, userId: req.user.id });
    res.json({ enabled, skipped });
  }));

  router.put('/:id/contents-placement', noStore, requireAdministratorSession, limitTo(60), asyncHandler(async (req, res) => {
    const libraryId = parseCanonicalDatabaseInt32Id(req.params.id), enabled = req.body?.enabled;
    if (libraryId === null) throw new ValidationError('Invalid library ID');
    if (typeof enabled !== 'boolean') throw new ValidationError('enabled must be true or false');
    const { changed, entry } = await setContentsPlacement(db, { libraryId, enabled, actorId: req.user.id, readTieRules });
    if (changed) logger?.info(`Placement from library contents was turned ${enabled ? 'on' : 'off'}`, { libraryIds: [libraryId], userId: req.user.id });
    res.json(entry);
  }));
}
