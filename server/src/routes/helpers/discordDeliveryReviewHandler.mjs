/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createDiscordDeliveryReviewRepository } from '../../services/discordDeliveryReviewRepository.mjs';
import { canonicalDatabaseBigintId } from '../../services/databaseIntegerValues.mjs';

export function createDiscordDeliveryReviewHandler(db) {
  const repository = createDiscordDeliveryReviewRepository(db);
  let active = 0;
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { before = null } = req.query;
    if (before !== null && (typeof before !== 'string' || canonicalDatabaseBigintId(before) === null)) {
      return res.status(400).json({ error: 'Invalid delivery cursor' });
    }
    if (active >= 4) {
      return res.status(503).json({ error: 'Delivery records are busy. Try again shortly.' });
    }
    active++;
    try {
      return res.json(await repository.list(before));
    } catch {
      return res.status(503).json({ error: 'Delivery records are unavailable. Try again shortly.' });
    } finally {
      active--;
    }
  };
}
