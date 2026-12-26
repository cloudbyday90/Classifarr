/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';

const review = {
  markPlacementRight: jest.fn(async (_db, _outcomes, { classificationId }) => ({ classification_id: classificationId, state: 'right', changed: true })),
  readAutomaticPlacements: jest.fn(async () => ({ items: [] })), PLACEMENTS_PER_PAGE: { usual: 50, most: 100 },
};
jest.unstable_mockModule('../../services/automaticPlacementReview.mjs', () => review);
const { requireReadWrite } = await import('../../middleware/apiKeyAuth.mjs');
const { errorHandler } = await import('../../middleware/errorHandler.mjs');
const { registerPlacementRoutes } = await import('../../routes/classificationRoutePlacements.mjs');

const db = {}, outcomeService = {};
const createApp = (principal) => {
  const app = express(), router = express.Router();
  registerPlacementRoutes(router, { db, requireReadWrite, outcomeService });
  app.use((req, _res, next) => { Object.assign(req, principal); next(); });
  return app.use('/api/classification', router).use(errorHandler);
};
const operator = createApp({ user: { id: 1, username: 'operator-1' } });
const LIST = '/api/classification/automatic-placements';
beforeEach(() => jest.clearAllMocks());

describe('the list', () => {
  test.each([
    ['', {}], ['?state=&before=&limit=', {}],
    ['?state=aged&before=9007199254740993&limit=100', { state: 'aged', before: '9007199254740993', limit: 100 }],
  ])('passes on what was asked for: "%s"', async (query, options) => {
    await request(operator).get(LIST + query).expect('Cache-Control', 'no-store').expect(200, { items: [] });
    expect(review.readAutomaticPlacements).toHaveBeenCalledWith(db, options);
  });

  test.each(['state=new', 'state=right&state=aged', 'before=0', 'before=1.5', 'before=x', 'limit=0', 'limit=101', 'limit=-1', 'limit=1e1'])(
    'refuses %s', async (query) => {
      const { status, body } = await request(operator).get(`${LIST}?${query}`);
      expect([status, JSON.stringify(body)]).toEqual([400, expect.stringContaining(`Invalid ${query.split('=')[0]}`)]);
      expect(review.readAutomaticPlacements).not.toHaveBeenCalled();
    });
});

describe('marking a placement right', () => {
  test.each([
    [{ user: { id: 1, username: ' operator-1 ' } }, 'operator-1'], [{ user: { id: 7 } }, '7'],
    [{ apiKey: { id: 3, permissions: 'read_write' } }, 'api-key:3'],
  ])('saves who did it: %j', async (principal, actor) => {
    await request(createApp(principal)).post(`${LIST}/12/right`).expect(200, { classification_id: '12', state: 'right', changed: true });
    expect(review.markPlacementRight).toHaveBeenCalledWith(db, outcomeService, { classificationId: '12', actor });
  });

  test.each([[{}, 401], [{ apiKey: { id: 3, permissions: 'read_only' } }, 403], [{ apiKey: { id: 3, permissions: 'webhook_only' } }, 403]])(
    'needs permission to change something: %j', async (principal, status) => {
      await request(createApp(principal)).post(`${LIST}/12/right`).expect(status);
      expect(review.markPlacementRight).not.toHaveBeenCalled();
    });

  test.each(['0', 'x', '1.5', '99999999999999999999'])('refuses the ID %s', async (id) => {
    await request(operator).post(`${LIST}/${id}/right`).expect(400);
    expect(review.markPlacementRight).not.toHaveBeenCalled();
  });
});
