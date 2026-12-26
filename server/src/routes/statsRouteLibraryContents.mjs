/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { libraryObservationHealthLimiterConfig } from '../config/rateLimits.mjs';
import { readInventoryDescriptionProgress } from '../services/inventoryDescriptionRefreshProgress.mjs';
import { readSelfCheckStatus } from '../services/libraryContentsSelfCheckStatus.mjs';

/** Saved results only. Asking for them never starts a test. */
export function registerLibraryContentsRoutes(router, { db, requireAdmin, rateLimit }) {
  if (typeof requireAdmin !== 'function' || typeof rateLimit !== 'function') throw new TypeError('Library contents results require protected access');
  router.get('/library-contents', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); },
    requireAdmin, rateLimit(libraryObservationHealthLimiterConfig), async (req, res) => {
      if (Object.keys(req.query).length) return res.status(400).json({ error: 'Library contents results do not accept query parameters' });
      try { return res.json({ ...await readSelfCheckStatus(db), similarTitleData: readInventoryDescriptionProgress() }); }
      catch { return res.status(503).json({ error: 'Library contents results are unavailable' }); }
    });
}
