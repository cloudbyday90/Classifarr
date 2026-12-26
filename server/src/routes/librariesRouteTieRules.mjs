/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { rateLimit } from 'express-rate-limit';
import { libraryObservationHealthLimiterConfig } from '../config/rateLimits.mjs';
import { requireAdministratorSession } from '../middleware/administratorSession.mjs';
import { readTieRulePairs, removeTieRule, setTieRule } from '../services/libraryTieRules.mjs';
import { asyncHandler } from '../utils/asyncHandler.mjs';

const limitTo = max => rateLimit({ ...libraryObservationHealthLimiterConfig, max,
  message: { error: 'Too many requests about libraries with the same contents, please try again later' } });

/** Register before the routes for a single library: `/:id` would take `tie-rules` for a library ID. */
export function registerTieRuleRoutes(router, { db, logger = null }) {
  const noStore = (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };

  router.get('/tie-rules', noStore, requireAdministratorSession, limitTo(120), asyncHandler(async (_req, res) => {
    res.json({ pairs: await readTieRulePairs(db) });
  }));

  router.put('/tie-rules', noStore, requireAdministratorSession, limitTo(30), asyncHandler(async (req, res) => {
    const { libraryIds, rule, chosenLibraryId } = req.body ?? {};
    const { tieRule, changed } = await setTieRule(db, { libraryIds, rule, chosenLibraryId, actorId: req.user.id });
    if (changed) logger?.info('The rule for two libraries with the same contents was set', { libraryIds: tieRule.libraryIds, rule: tieRule.rule, userId: req.user.id });
    res.json(tieRule);
  }));

  router.delete('/tie-rules/:id', noStore, requireAdministratorSession, limitTo(30), asyncHandler(async (req, res) => {
    const tieRule = await removeTieRule(db, { id: req.params.id, actorId: req.user.id });
    logger?.info('The rule for two libraries with the same contents was removed', { libraryIds: tieRule.libraryIds, userId: req.user.id });
    res.json(tieRule);
  }));
}
