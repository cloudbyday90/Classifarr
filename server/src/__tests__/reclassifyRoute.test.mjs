/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeEach, expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { registerCorrectionRoutes } from '../routes/classificationRouteCorrections.mjs';
import { requireReadWrite } from '../middleware/apiKeyAuth.mjs';
import { errorHandler } from '../middleware/errorHandler.mjs';
import { AppError, NotFoundError, ValidationError } from '../utils/appError.mjs';
import { moveBlocked } from '../services/reclassificationMoveContract.mjs';

const reclassificationService = { executeReclassification: jest.fn() };
let identity;
const app = express();
app.use(express.json(), (req, _res, next) => { Object.assign(req, identity); next(); });
const router = express.Router();
registerCorrectionRoutes(router, { db: {}, reclassificationService, logger: { info: jest.fn() }, requireReadWrite,
  policyManualCorrectionTransactionService: {} });
app.use(router, errorHandler);
const reclassify = (body = {}) => request(app).post('/reclassify').send({ classification_id: 7, target_library_id: 8, ...body });

beforeEach(() => {
  identity = { user: { id: 1, username: 'signed-in-operator' } };
  reclassificationService.executeReclassification.mockReset().mockResolvedValue({ success: true });
});

test('a read-only key cannot move a title', async () => {
  identity = { apiKey: { id: 3, permissions: 'read_only' } };
  expect((await reclassify()).status).toBe(403);
  expect(reclassificationService.executeReclassification).not.toHaveBeenCalled();
});

test.each([
  ['the session', { user: { id: 1, username: 'signed-in-operator' } }, 'signed-in-operator'],
  ['the API key', { apiKey: { id: 3, permissions: 'read_write' } }, 'api-key:3'],
])('the actor comes from %s and never from the request body', async (_name, who, actor) => {
  identity = who;
  const response = await reclassify({ corrected_by: 'someone else', recording: null, expectedRevision: 'x' });
  expect(response.status).toBe(200);
  expect(response.body).toEqual({ success: true });
  expect(reclassificationService.executeReclassification).toHaveBeenCalledWith({
    classificationId: 7, targetLibraryId: 8, correctedBy: actor,
    recording: { authorization: { version: expect.any(String), actorId: actor, authenticated: true } },
  });
});

test.each([[true, true], [undefined, false]])('a refused move answers 409 (nothing started: %s)', async (recordOnly, expected) => {
  reclassificationService.executeReclassification.mockRejectedValue(
    Object.assign(moveBlocked('move_mapping_invalid', 'Configure both libraries.'), { recordOnly }));
  const response = await reclassify();
  expect(response.status).toBe(409);
  expect(response.body).toEqual({ error: 'Configure both libraries.', code: 'move_mapping_invalid',
    message: 'Configure both libraries.', record_only: expected });
});

test('a move that is finished in the background answers 503 without offering to record it', async () => {
  reclassificationService.executeReclassification.mockRejectedValue(
    new AppError('Scheduled recovery finishes it.', 503, { code: 'move_dependency_unavailable', isOperational: true }));
  const response = await reclassify();
  expect(response.status).toBe(503);
  expect(response.body).toEqual({ error: 'Scheduled recovery finishes it.', code: 'move_dependency_unavailable',
    message: 'Scheduled recovery finishes it.' });
});

test.each([[404, new NotFoundError('Classification not found')], [400, new ValidationError('Already assigned.')],
  [500, Object.assign(new Error('connection lost'), { code: 'ECONNRESET' })]])('other failures keep status %i', async (status, error) => {
  reclassificationService.executeReclassification.mockRejectedValue(error);
  const response = await reclassify();
  expect(response.status).toBe(status);
  expect(response.body).not.toHaveProperty('record_only');
});

test('both IDs are required', async () => {
  expect((await reclassify({ target_library_id: null })).status).toBe(400);
  expect(reclassificationService.executeReclassification).not.toHaveBeenCalled();
});
