/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { requireReadWrite } from '../../middleware/apiKeyAuth.mjs';
import { errorHandler } from '../../middleware/errorHandler.mjs';
import { registerMoveRoutes } from '../../routes/classificationRouteMoves.mjs';
import { moveBlocked } from '../../services/reclassificationMoveContract.mjs';
import { AppError, NotFoundError, ValidationError } from '../../utils/appError.mjs';

const reclassificationService = { listUnfinishedMoves: jest.fn(), checkMoveAgain: jest.fn(), giveUpMove: jest.fn() };
const createApp = (principal) => {
  const app = express(), router = express.Router();
  registerMoveRoutes(router, { reclassificationService, requireReadWrite });
  app.use(express.json(), (req, _res, next) => { Object.assign(req, principal); next(); });
  return app.use('/api/classification', router).use(errorHandler);
};
const operator = createApp({ user: { id: 1, username: 'operator-1' } });
const ID = '00000000-0000-4000-8000-000000000001', MOVES = '/api/classification/moves';
const given = { status: 'given_up', replayed: false, given_up: { at: '2026-03-01T10:00:00+00:00', by: 'operator-1', state_before: 'moving',
  reason_before: 'move_dependency_unavailable', observed: { oldFolder: 'present', newFolder: 'absent', arr: 'unknown' } } };
beforeEach(() => {
  jest.resetAllMocks();
  reclassificationService.listUnfinishedMoves.mockResolvedValue({ total: 1, items: [{ id: ID }] });
  reclassificationService.checkMoveAgain.mockResolvedValue({ status: 'completed' });
  reclassificationService.giveUpMove.mockResolvedValue(given);
});

test('the list says how many there are', async () => {
  await request(operator).get(`${MOVES}/unfinished`).expect('Cache-Control', 'no-store')
    .expect(200, { version: 'unfinished_moves.v1', total: 1, items: [{ id: ID }] });
});

describe.each([['check', 'checkMoveAgain', { status: 'completed' }], ['give-up', 'giveUpMove', given]])('POST /moves/:id/%s', (path, method, answer) => {
  const post = (app = operator) => request(app).post(`${MOVES}/${ID}/${path}`);

  test('passes on the answer', async () => {
    await post().send({ actor: 'someone else', operationId: 'x' }).expect('Cache-Control', 'no-store').expect(200, answer);
    expect(reclassificationService[method].mock.calls).toEqual([[method === 'giveUpMove' ? { operationId: ID, actor: 'operator-1' } : { operationId: ID }]]);
  });

  test.each([[{}, 401], [{ apiKey: { id: 3, permissions: 'read_only' } }, 403], [{ apiKey: { id: 3, permissions: 'webhook_only' } }, 403]])(
    'needs permission to change something: %j', async (principal, status) => {
      await post(createApp(principal)).expect('Cache-Control', 'no-store').expect(status);
      expect(reclassificationService[method]).not.toHaveBeenCalled();
    });

  test.each([
    [400, undefined, new ValidationError('Invalid move ID')], [404, undefined, new NotFoundError('Move not found')],
    [409, 'move_busy', new AppError('Another media move is active.', 409, { code: 'move_busy' })],
    [409, 'move_already_completed', moveBlocked('move_already_completed', 'This move finished in the meantime.')],
    [503, 'move_dependency_unavailable', new AppError('Not confirmed.', 503, { code: 'move_dependency_unavailable', isOperational: true })],
  ])('answers %i with the code %s', async (status, code, error) => {
    reclassificationService[method].mockRejectedValue(error);
    const response = await post().expect('Cache-Control', 'no-store');
    expect([response.status, response.body.code]).toEqual([status, code]);
    if (code) expect(response.body.message).toBe(error.message);
  });
});

test('an API key is named as who gave the move up', async () => {
  await request(createApp({ apiKey: { id: 3, permissions: 'admin' } })).post(`${MOVES}/${ID}/give-up`).expect(200);
  expect(reclassificationService.giveUpMove).toHaveBeenCalledWith({ operationId: ID, actor: 'api-key:3' });
});
