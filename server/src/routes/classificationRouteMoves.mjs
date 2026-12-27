/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { asyncHandler } from '../utils/asyncHandler.mjs';
import { getCorrectionActor, rethrowMoveError } from './classificationRouteCorrections.mjs';

const noStore = (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };

/** Moves to another library that did not finish: what they are, checking one again, and giving one up. */
export function registerMoveRoutes(router, { reclassificationService, requireReadWrite }) {
  router.use('/moves', noStore);

  router.get('/moves/unfinished', asyncHandler(async (_req, res) => {
    const { total, items } = await reclassificationService.listUnfinishedMoves();
    res.json({ version: 'unfinished_moves.v1', total, items });
  }));

  router.post('/moves/:id/check', requireReadWrite, asyncHandler(async (req, res) => {
    res.json(await reclassificationService.checkMoveAgain({ operationId: req.params.id }).catch(rethrowMoveError));
  }));

  router.post('/moves/:id/give-up', requireReadWrite, asyncHandler(async (req, res) => {
    res.json(await reclassificationService.giveUpMove({ operationId: req.params.id, actor: getCorrectionActor(req) }).catch(rethrowMoveError));
  }));
}
