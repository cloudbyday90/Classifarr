/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

import request from 'supertest';
import { jest } from '@jest/globals';
import express from 'express';
import { createLoggerModuleMock, createStandardDbMock } from './helpers/setupRouteTest.mjs';
import { createNamedServiceStub } from './helpers/mockFactory.mjs';
import { errorHandler } from '../middleware/errorHandler.mjs';

const query = jest.fn();
const {
  service: promptBuilder,
  module: promptBuilderModule,
} = createNamedServiceStub('promptBuilder', ['buildPrompt']);
const { buildPrompt } = promptBuilder;

jest.unstable_mockModule('../config/database.mjs', () => ({
  ...createStandardDbMock(query), withTransaction: async callback => callback({ query }),
}));

jest.unstable_mockModule('../utils/logger.mjs', () => createLoggerModuleMock().module);

jest.unstable_mockModule('../services/promptBuilder.mjs', () => promptBuilderModule);

const { router: promptsRouter } = await import('../routes/prompts.mjs');

const QUEUE_RETIRED = {
  error: 'This prompt queue endpoint is retired. Open the Classifarr Command Center to review items that need a decision.',
  code: 'prompt_queue_retired',
};
const RESPONSE_RETIRED = {
  error: 'This prompt response endpoint is retired. Open the Classifarr Command Center to review the item.',
  code: 'prompt_response_retired',
};

describe('Prompts API Routes', () => {
  let app;
  let user;

  beforeEach(() => {
    jest.clearAllMocks();
    user = { role: 'admin' };
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => { if (user) req.user = user; next(); });
    app.use('/api/prompts', promptsRouter);
    app.use(errorHandler);
  });

  test.each(['42x', '042', '0', '-42', '9223372036854775808'])(
    'rejects invalid History ID %s from prompt detail before database work', async id => {
      await request(app).get(`/api/prompts/${id}`).expect(400);
      expect(query).not.toHaveBeenCalled();
    },
  );

  describe.each(['/api/prompts/pending', '/api/prompts/batch'])('GET %s', (path) => {
    test.each([{}, { limit: 200, offset: 5 }, { limit: 'invalid' }])('is retired for query %j', async (params) => {
      const response = await request(app).get(path).query(params)
        .expect('Cache-Control', 'no-store')
        .expect(410);
      expect(response.body).toEqual(QUEUE_RETIRED);
      expect(response.headers.location).toBeUndefined();
      expect(query).not.toHaveBeenCalled();
      expect(buildPrompt).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/prompts/:id/respond', () => {
    test.each([
      ['1', { selectedLibraryId: '1', selectedPolicyId: 10 }],
      ['1', { reasons: [] }],
      ['invalid', { selectedLibraryId: 1 }],
      ['9223372036854775808', {}],
    ])('is retired for id %s after the admin check, without request validation', async (id, body) => {
      const response = await request(app).post(`/api/prompts/${id}/respond`).send(body)
        .expect('Cache-Control', 'no-store')
        .expect(410);
      expect(response.body).toEqual(RESPONSE_RETIRED);
      expect(response.headers.location).toBeUndefined();
      expect(query).not.toHaveBeenCalled();
    });

    test('still requires an admin', async () => {
      user = { role: 'viewer' };
      await request(app).post('/api/prompts/1/respond').send({ selectedLibraryId: 1 }).expect(403);
      user = null;
      await request(app).post('/api/prompts/1/respond').send({ selectedLibraryId: 1 }).expect(401);
      expect(query).not.toHaveBeenCalled();
    });
  });
  describe('GET /api/prompts/:id', () => {
    test('should return prompt details with rich context', async () => {
      const mockClassification = {
        id: 1,
        tmdb_id: 603,
        media_type: 'movie',
        title: 'The Matrix',
        year: 1999,
        metadata: '{"genres":["Action","Sci-Fi"]}',
        confidence: 65,
        pending_reason: 'low_confidence',
        created_at: '2023-12-01T10:00:00Z',
        classification_method: 'policy',
        classification_result: '{"ranked":[]}',
      };

      const mockPrompt = {
        type: 'low_confidence',
        title: 'The Matrix (1999)',
        confidence: 65,
      };

      query.mockResolvedValueOnce({ rows: [mockClassification] });
      buildPrompt.mockResolvedValue(mockPrompt);

      const response = await request(app)
        .get('/api/prompts/1');

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data.id).toBe(1);
      expect(response.body.data.prompt).toEqual(mockPrompt);
      expect(buildPrompt).toHaveBeenCalled();
    });

    test('should validate id parameter', async () => {
      const response = await request(app)
        .get('/api/prompts/invalid');

      expect(response.status).toBe(400);
      expect(response.body.error).toContain('Invalid prompt ID');
    });

    test('should return 404 for non-existent prompt', async () => {
      query.mockResolvedValueOnce({ rows: [] });

      const response = await request(app)
        .get('/api/prompts/999');

      expect(response.status).toBe(404);
      expect(response.body.error).toContain('not found');
    });
  });

});
