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

import { jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';
import { createConsoleSpy } from './setup/consoleHelpers.mjs';
import { errorHandler } from '../middleware/errorHandler.mjs';
import { contentsRecord } from './fixtures/placementQuestion.mjs';
import {
  createDbRowsResult,
  createLoggerModuleMock,
  createNamedMockModule,
  createServiceStubs,
} from './helpers/mockFactory.mjs';

const { module: mockLoggerModule } = createLoggerModuleMock();

const mockDb = (() => {
  const mockQuery = jest.fn().mockResolvedValue(createDbRowsResult());
  return {
    query: mockQuery,
    pool: {
      connect: jest.fn().mockResolvedValue({
        query: mockQuery,
        release: jest.fn(),
      }),
      on: jest.fn(),
    },
  };
})();

const mockProviderLock = {
  loadConfig: jest.fn(),
  acquireLock: jest.fn().mockResolvedValue(true),
  releaseLock: jest.fn(),
  heartbeat: jest.fn(),
};

const mockClassificationService = createServiceStubs(['routeToArr']);

const mockClarificationService = createServiceStubs([
  'getPendingClassifications',
  'resolveRuntimeQuestionAnswer',
]);

const mockClassificationOutcomeService = createServiceStubs();

const mockReclassificationService = createServiceStubs();

const mockPatternReinforcementService = createServiceStubs();

const mockLibraryProfileService = createServiceStubs();

const mockClassificationRetryService = createServiceStubs(['retryClassifications']);

const mockNativePendingRouteOutcomePersistence = createServiceStubs([
  'recordNativePendingRouteOutcome',
]);

jest.unstable_mockModule('../utils/logger.mjs', () => mockLoggerModule);

jest.unstable_mockModule('../config/database.mjs', () => createNamedMockModule('pool', mockDb));

jest.unstable_mockModule('../services/providerLock.mjs', () => createNamedMockModule('providerLock', mockProviderLock));

jest.unstable_mockModule('../services/classification.mjs', () => createNamedMockModule('classificationService', mockClassificationService));

jest.unstable_mockModule('../services/clarificationService.mjs', () => createNamedMockModule('clarificationService', mockClarificationService));

jest.unstable_mockModule('../services/classificationOutcomeService.mjs', () => createNamedMockModule('classificationOutcomeService', mockClassificationOutcomeService));

jest.unstable_mockModule('../services/reclassificationService.mjs', () => createNamedMockModule('reclassificationService', mockReclassificationService));

jest.unstable_mockModule('../services/patternReinforcementService.mjs', () => createNamedMockModule('patternReinforcementService', mockPatternReinforcementService));

jest.unstable_mockModule('../services/libraryProfileService.mjs', () => createNamedMockModule('libraryProfileService', mockLibraryProfileService));

jest.unstable_mockModule('../services/classificationRetryService.mjs', () => createNamedMockModule('classificationRetryService', mockClassificationRetryService));

jest.unstable_mockModule('../services/policyNativePendingRouteOutcomePersistence.mjs', () => (
  mockNativePendingRouteOutcomePersistence
));

const { createClassificationRouter } = await import('../routes/classificationRouteShared.mjs');
const { PATTERN_SIGNAL_TYPES } = await import('../services/signalCollector.mjs');
const { requireReadWrite } = await import('../middleware/apiKeyAuth.mjs');
const { STALE_AWAITING_DECISION_DAYS } = await import('../constants/classificationFlow.mjs');
const { classificationEvidenceService } = await import('../services/classificationEvidenceService.mjs');
const { normalizePolicyRuntimeQuestion } = await import('../services/policyRuntimeQuestionNormalizer.mjs');
const { buildPolicyRuntimeQuestionAnswerContract } = await import('../services/policyRuntimeQuestionAnswerContract.mjs');
const { needsAttentionStatusSql } = await import('../services/clarificationPendingQueries.mjs');
const { registerPendingRoutes } = await import('../routes/classificationRoutePending.mjs');
const { readRetryResultCheckProgress } = await import('../services/retryResultCheckProgress.mjs');

const db = mockDb;
const classificationService = mockClassificationService;
const clarificationService = mockClarificationService;
const classificationRetryService = mockClassificationRetryService;
const classificationOutcomeService = mockClassificationOutcomeService;
const nativePendingRouteOutcomePersistence = mockNativePendingRouteOutcomePersistence;
const { createLogger } = mockLoggerModule;

function buildClassificationRouter(reclassificationService = {}) {
  return createClassificationRouter({
    express,
    db,
    classificationService,
    classificationRetryService,
    classificationOutcomeService,
    clarificationService,
    classificationEvidenceService,
    PATTERN_SIGNAL_TYPES,
    createLogger,
    requireReadWrite,
    STALE_AWAITING_DECISION_DAYS,
    reclassificationService,
  });
}

function normalizedPolicyQuestion() {
  return normalizePolicyRuntimeQuestion({
    metadata: { media_type: 'movie' },
    libraries: [{ id: 8, name: 'Movies', media_type: 'movie', is_active: true }],
    policyResult: { ranked: [{ library_id: 8, score: 90 }] },
  });
}

describe('Classification Routes - Pending Resolution', () => {
  let app;
  let consoleWarnSpy;
  let consoleErrorSpy;

  beforeAll(() => {
    consoleWarnSpy = createConsoleSpy('warn', { suppress: true });
    consoleErrorSpy = createConsoleSpy('error', { suppress: true });
  });

  afterAll(() => {
    consoleWarnSpy.restore();
    consoleErrorSpy.restore();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    clarificationService.getPendingClassifications.mockReset();
    clarificationService.getPendingClassifications.mockResolvedValue([]);
    clarificationService.resolveRuntimeQuestionAnswer.mockReset();
    nativePendingRouteOutcomePersistence.recordNativePendingRouteOutcome.mockReset();
    nativePendingRouteOutcomePersistence.recordNativePendingRouteOutcome.mockResolvedValue({
      persisted: false,
      reason: 'not_applicable',
      routeOutcome: { eventTypeId: null },
    });

    // Reset default mock implementations
    db.query.mockImplementation(async (sql) => {
      if (typeof sql === 'string' && sql.includes('SELECT id FROM libraries')) {
        return { rows: [{ id: 1 }] };
      }
      return createDbRowsResult();
    });
    
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      // These legacy routing assertions remain focused on post-resolution
      // routing. The production client sends the contract payload directly.
      const libraryId = Number(req.body?.library_id);
      if (req.path.endsWith('/resolve') &&
          !Object.hasOwn(req.body || {}, 'generate_rule') &&
          Number.isInteger(libraryId) && libraryId > 0) {
        req.body = {
          contract_version: 'policy.runtime_question_answer.v1',
          contract_fingerprint: 'test-contract-fingerprint',
          action_id: 'confirm_destination',
          destination_library_id: libraryId,
        };
      }
      next();
    });
    app.use((req, _res, next) => {
      req.user = { id: 1, username: 'admin', role: 'admin' };
      next();
    });
    app.use('/api/classification', buildClassificationRouter());
    app.use(errorHandler);
  });

  describe('POST /pending/:id/resolve', () => {
    test.each([true, [1], '01', ' 1', '1e0', '0x1', '1\n', 2147483648].map(value => ({ value })))(
      'rejects invalid destination $value before any lookup', async ({ value }) => {
        const response = await request(app).post('/api/classification/pending/1/resolve')
          .send({ contract_version: 'policy.runtime_question_answer.v1', contract_fingerprint: 'exact-answer-fingerprint',
            action_id: 'confirm_destination', destination_library_id: value }).expect(400);
        expect(response.body.error).toBe('Invalid policy question answer');
        expect(db.query).not.toHaveBeenCalled();
        expect(clarificationService.resolveRuntimeQuestionAnswer).not.toHaveBeenCalled();
      },
    );
    test.each(['1x', '1.0', '01', '+1', '0', '-1', '1e2', '1\n', '9223372036854775808'])(
      'rejects ambiguous History ID %s before any lookup', async id => {
        await request(app).post(`/api/classification/pending/${encodeURIComponent(id)}/resolve`)
          .send({ contract_version: 'policy.runtime_question_answer.v1', contract_fingerprint: 'exact-answer-fingerprint',
            action_id: 'confirm_destination', destination_library_id: 1 }).expect(400);
        expect(db.query).not.toHaveBeenCalled();
        expect(clarificationService.resolveRuntimeQuestionAnswer).not.toHaveBeenCalled();
      },
    );
    test('rejects a legacy free-form answer payload', async () => {
      const response = await request(app)
        .post('/api/classification/pending/1/resolve')
        .send({
          library_id: 'movies',
          selected_option: 'Movies',
          resolved_by: 'test-user'
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('Invalid policy question answer');
      expect(clarificationService.resolveRuntimeQuestionAnswer).not.toHaveBeenCalled();
    });

    test('rejects an unknown destination before resolving', async () => {
      db.query.mockImplementationOnce(async () => createDbRowsResult());

      const response = await request(app)
        .post('/api/classification/pending/1/resolve')
        .send({
          library_id: 9999,
          selected_option: 'Movies',
          resolved_by: 'test-user'
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('Invalid destination_library_id');
      expect(clarificationService.resolveRuntimeQuestionAnswer).not.toHaveBeenCalled();
    });

    test('rejects removed rule-generation input', async () => {
      const response = await request(app)
        .post('/api/classification/pending/1/resolve')
        .send({
          library_id: 10,
          generate_rule: 'maybe'
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('Invalid policy question answer');
      expect(clarificationService.resolveRuntimeQuestionAnswer).not.toHaveBeenCalled();
    });

    test('should resolve and route to Radarr when library has arr mapping', async () => {
      clarificationService.resolveRuntimeQuestionAnswer.mockResolvedValue({
        success: true,
        classificationId: 1,
        libraryId: 10,
        libraryName: 'Action Movies',
        shouldRoute: true,
      });

      // Mock classification query with library data
      db.query
        .mockResolvedValueOnce({ rows: [{ id: 10 }] })
        .mockResolvedValueOnce({
          // First call - get classification with library
          rows: [{
            id: 1,
            library_id: 10,
            metadata: JSON.stringify({ tmdb_id: 12345, title: 'Test Movie', year: 2024 }),
            arr_type: 'radarr',
            arr_id: 1,
            radarr_settings: { quality_profile_id: 4, root_folder_path: '/movies' },
            sonarr_settings: null,
            library_name: 'Action Movies'
          }]
        })
        .mockResolvedValueOnce({
          // Second call - update status to routed
          rows: []
        });

      // Mock routeToArr
      classificationService.routeToArr.mockResolvedValue({ routed: true, reason: 'routed', error: null });

      const response = await request(app)
        .post('/api/classification/pending/1/resolve')
        .send({
          library_id: 10,
          selected_option: 'Action Movies',
          resolved_by: 'test-user'
        });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.routed).toBe(true);
      expect(response.body.routingError).toBe(null);

      // Verify routeToArr was called with correct parameters
      expect(classificationService.routeToArr).toHaveBeenCalledWith(
        { tmdb_id: 12345, title: 'Test Movie', year: 2024 },
        expect.objectContaining({
          id: 10,
          arr_type: 'radarr',
          arr_id: 1,
          radarr_settings: { quality_profile_id: 4, root_folder_path: '/movies' },
          sonarr_settings: null,
          name: 'Action Movies'
        })
      );

      // Verify status was updated to 'routed'
      expect(db.query).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE classification_history SET status'),
        expect.arrayContaining(['routed', 1])
      );
    });

    test('should resolve and route to Sonarr when library has arr mapping', async () => {
      clarificationService.resolveRuntimeQuestionAnswer.mockResolvedValue({
        success: true,
        classificationId: 2,
        libraryId: 20,
        libraryName: 'TV Shows',
        shouldRoute: true,
      });

      db.query
        .mockResolvedValueOnce({ rows: [{ id: 20 }] })
        .mockResolvedValueOnce({
          rows: [{
            id: 2,
            library_id: 20,
            metadata: JSON.stringify({ tmdb_id: 67890, title: 'Test Series', year: 2024 }),
            arr_type: 'sonarr',
            arr_id: 2,
            radarr_settings: null,
            sonarr_settings: { quality_profile_id: 3, root_folder_path: '/tv' },
            library_name: 'TV Shows'
          }]
        })
        .mockResolvedValueOnce({
          rows: []
        });

      classificationService.routeToArr.mockResolvedValue({ routed: true, reason: 'routed', error: null });

      const response = await request(app)
        .post('/api/classification/pending/2/resolve')
        .send({
          library_id: 20,
          selected_option: 'TV Shows'
        });

      expect(response.status).toBe(200);
      expect(response.body.routed).toBe(true);
      expect(classificationService.routeToArr).toHaveBeenCalled();
    });

    test('persists the native successful route after routing returns', async () => {
      clarificationService.resolveRuntimeQuestionAnswer.mockResolvedValue({
        success: true,
        classificationId: 31,
        libraryId: 30,
        libraryName: 'Animated Movies',
        shouldRoute: true,
        nativeResolutionProvenance: {
          statusId: 'outcome_only',
          selection: {
            selectedDestination: {
              libraryId: 30,
              libraryName: 'Animated Movies',
            },
          },
        },
      });

      db.query
        .mockResolvedValueOnce({ rows: [{ id: 30 }] })
        .mockResolvedValueOnce({
          rows: [{
            id: 31,
            library_id: 30,
            metadata: JSON.stringify({ tmdb_id: 11111, title: 'Test Movie' }),
            arr_type: 'radarr',
            arr_id: 1,
            radarr_settings: null,
            sonarr_settings: null,
            library_name: 'Animated Movies',
          }],
        })
        .mockResolvedValueOnce(createDbRowsResult());
      classificationService.routeToArr.mockResolvedValue({
        attempted: true,
        routed: true,
        reason: 'routed',
        error: null,
      });
      nativePendingRouteOutcomePersistence.recordNativePendingRouteOutcome.mockResolvedValue({
        persisted: true,
        reason: null,
        routeOutcome: { eventTypeId: 'route_succeeded' },
      });

      const response = await request(app)
        .post('/api/classification/pending/31/resolve')
        .send({ library_id: 30, selected_option: 'Resolve current item' });

      expect(response.status).toBe(200);
      expect(nativePendingRouteOutcomePersistence.recordNativePendingRouteOutcome).toHaveBeenCalledWith({
        classificationId: 31,
        nativeResolutionProvenance: expect.objectContaining({ statusId: 'outcome_only' }),
        routingOutcome: expect.objectContaining({ routed: true, reason: 'routed' }),
      });
    });

    test('records a native missing mapping when library lacks arr_type', async () => {
      clarificationService.resolveRuntimeQuestionAnswer.mockResolvedValue({
        success: true,
        classificationId: 3,
        libraryId: 30,
        libraryName: 'No Arr Library',
        shouldRoute: true,
        nativeResolutionProvenance: {
          statusId: 'outcome_only',
          selection: {
            selectedDestination: {
              libraryId: 30,
              libraryName: 'No Arr Library',
            },
          },
        },
      });

      db.query
        .mockResolvedValueOnce({ rows: [{ id: 30 }] })
        .mockResolvedValueOnce({
          rows: [{
            id: 3,
            library_id: 30,
            metadata: JSON.stringify({ tmdb_id: 11111, title: 'Test Movie' }),
            arr_type: null,  // No arr mapping
            arr_id: null,
            radarr_settings: null,
            sonarr_settings: null,
            library_name: 'No Arr Library'
          }]
        });
      classificationService.routeToArr.mockResolvedValue({
        attempted: false,
        routed: false,
        reason: 'no_mapping',
        error: null,
      });
      nativePendingRouteOutcomePersistence.recordNativePendingRouteOutcome.mockResolvedValue({
        persisted: true,
        reason: null,
        routeOutcome: { eventTypeId: 'route_failed_missing_mapping' },
      });

      const response = await request(app)
        .post('/api/classification/pending/3/resolve')
        .send({
          library_id: 30,
          selected_option: 'No Arr Library'
        });

      expect(response.status).toBe(200);
      expect(response.body.routed).toBe(false);
      expect(classificationService.routeToArr).toHaveBeenCalled();
      expect(nativePendingRouteOutcomePersistence.recordNativePendingRouteOutcome).toHaveBeenCalledWith(
        expect.objectContaining({
          classificationId: 3,
          routingOutcome: expect.objectContaining({ reason: 'no_mapping' }),
        }),
      );
    });

    test('should attempt routing when arr_id is missing but arr_type exists', async () => {
      clarificationService.resolveRuntimeQuestionAnswer.mockResolvedValue({
        success: true,
        classificationId: 6,
        libraryId: 60,
        libraryName: 'Movies',
        shouldRoute: true,
      });

      db.query
        .mockResolvedValueOnce({ rows: [{ id: 60 }] })
        .mockResolvedValueOnce({
          rows: [{
            id: 6,
            library_id: 60,
            metadata: JSON.stringify({ tmdb_id: 33333, title: 'Test Movie' }),
            arr_type: 'radarr',
            arr_id: null,
            radarr_settings: null,
            sonarr_settings: null,
            library_name: 'Movies'
          }]
        })
        .mockResolvedValueOnce(createDbRowsResult());

      classificationService.routeToArr.mockResolvedValue({ routed: true, reason: 'routed', error: null });

      const response = await request(app)
        .post('/api/classification/pending/6/resolve')
        .send({
          library_id: 60,
          selected_option: 'Movies'
        });

      expect(response.status).toBe(200);
      expect(classificationService.routeToArr).toHaveBeenCalled();
    });

    test('should succeed even if routing fails', async () => {
      clarificationService.resolveRuntimeQuestionAnswer.mockResolvedValue({
        success: true,
        classificationId: 4,
        libraryId: 40,
        libraryName: 'Movies',
        shouldRoute: true,
      });

      db.query
        .mockResolvedValueOnce({ rows: [{ id: 40 }] })
        .mockResolvedValueOnce({
          rows: [{
            id: 4,
            library_id: 40,
            metadata: JSON.stringify({ tmdb_id: 22222, title: 'Test Movie' }),
            arr_type: 'radarr',
            arr_id: 1,
            radarr_settings: { quality_profile_id: 4 },
            sonarr_settings: null,
            library_name: 'Movies'
          }]
        });

      // Mock routing failure
      const routingError = new Error('Radarr API connection failed');
      classificationService.routeToArr.mockRejectedValue(routingError);

      const response = await request(app)
        .post('/api/classification/pending/4/resolve')
        .send({
          library_id: 40,
          selected_option: 'Movies'
        });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.routed).toBe(false);
      expect(response.body.routingError).toBe('Radarr API connection failed');
    });

    test('should return routing reason when routing is skipped without exception', async () => {
      clarificationService.resolveRuntimeQuestionAnswer.mockResolvedValue({
        success: true,
        classificationId: 44,
        libraryId: 40,
        libraryName: 'TV Shows',
        shouldRoute: true,
      });

      db.query
        .mockResolvedValueOnce({ rows: [{ id: 40 }] })
        .mockResolvedValueOnce({
          rows: [{
            id: 44,
            library_id: 40,
            metadata: JSON.stringify({ tmdb_id: 22222, title: 'Test Show' }),
            arr_type: 'sonarr',
            arr_id: 2,
            radarr_settings: null,
            sonarr_settings: { quality_profile_id: 4, root_folder_path: '/tv' },
            library_name: 'TV Shows'
          }]
        });

      classificationService.routeToArr.mockResolvedValue({
        routed: false,
        reason: 'missing_tvdb_id',
        error: null
      });

      const response = await request(app)
        .post('/api/classification/pending/44/resolve')
        .send({
          library_id: 40,
          selected_option: 'TV Shows'
        });

      expect(response.status).toBe(200);
      expect(response.body.routed).toBe(false);
      expect(response.body.routingError).toBe(null);
      expect(response.body.routingReason).toBe('missing_tvdb_id');
    });

    test('should handle metadata as object (JSONB)', async () => {
      clarificationService.resolveRuntimeQuestionAnswer.mockResolvedValue({
        success: true,
        classificationId: 5,
        libraryId: 50,
        libraryName: 'Movies',
        shouldRoute: true,
      });

      db.query
        .mockResolvedValueOnce({ rows: [{ id: 50 }] })
        .mockResolvedValueOnce({
          rows: [{
            id: 5,
            library_id: 50,
            metadata: { tmdb_id: 33333, title: 'Test Movie' },  // Already an object
            arr_type: 'radarr',
            arr_id: 1,
            radarr_settings: {},
            sonarr_settings: null,
            library_name: 'Movies'
          }]
        })
        .mockResolvedValueOnce({
          rows: []
        });

      classificationService.routeToArr.mockResolvedValue({ routed: true, reason: 'routed', error: null });

      const response = await request(app)
        .post('/api/classification/pending/5/resolve')
        .send({
          library_id: 50
        });

      expect(response.status).toBe(200);
      expect(classificationService.routeToArr).toHaveBeenCalledWith(
        { tmdb_id: 33333, title: 'Test Movie' },
        expect.any(Object)
      );
    });

    test('returns 400 when a contract destination is missing', async () => {
      const response = await request(app)
        .post('/api/classification/pending/1/resolve')
        .send({
          selected_option: 'Test'
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('Invalid policy question answer');
    });

    test('should not route when shouldRoute is false', async () => {
      clarificationService.resolveRuntimeQuestionAnswer.mockResolvedValue({
        success: true,
        classificationId: 6,
        libraryId: 60,
        libraryName: 'Movies',
        shouldRoute: false,  // Don't route
      });

      const response = await request(app)
        .post('/api/classification/pending/6/resolve')
        .send({
          library_id: 60
        });

      expect(response.status).toBe(200);
      expect(response.body.routed).toBe(false);
      expect(classificationService.routeToArr).not.toHaveBeenCalled();
    });

    test('passes only the normalized answer contract to the resolver', async () => {
      clarificationService.resolveRuntimeQuestionAnswer.mockResolvedValueOnce({
        success: true,
        classificationId: 6,
        libraryId: 60,
        libraryName: 'Movies',
        shouldRoute: false,
      });

      const response = await request(app)
        .post('/api/classification/pending/6/resolve')
        .send({
          contract_version: 'policy.runtime_question_answer.v1',
          contract_fingerprint: 'current-contract-fingerprint',
          action_id: 'confirm_destination',
          destination_library_id: '60',
        });

      expect(response.status).toBe(200);
      expect(clarificationService.resolveRuntimeQuestionAnswer).toHaveBeenCalledWith(
        6,
        {
          contract_version: 'policy.runtime_question_answer.v1',
          contract_fingerprint: 'current-contract-fingerprint',
          action_id: 'confirm_destination',
          destination_library_id: 60,
        },
        'admin',
        { authenticated: true, operatorAuditActorId: 1 },
      );
    });

    test('should return service status codes for stale pending resolutions', async () => {
      clarificationService.resolveRuntimeQuestionAnswer.mockRejectedValue(
        Object.assign(new Error('Classification is no longer awaiting decision'), { statusCode: 409 })
      );

      const response = await request(app)
        .post('/api/classification/pending/6/resolve')
        .send({
          library_id: 60
        });

      expect(response.status).toBe(409);
      expect(response.body.error).toBe('Classification is no longer awaiting decision');
    });

    test('should return 409 when the policy question is stale', async () => {
      clarificationService.resolveRuntimeQuestionAnswer.mockRejectedValue(
        Object.assign(
          new Error('Policy question is stale and must be retried'),
          { statusCode: 409, code: 'policy_question_stale' }
        )
      );

      const response = await request(app)
        .post('/api/classification/pending/6/resolve')
        .send({
          library_id: 60
        });

      expect(response.status).toBe(409);
      expect(response.body.error).toBe('Policy question is stale and must be retried');
    });

    test('should return 400 when the selected library is not a current policy option', async () => {
      clarificationService.resolveRuntimeQuestionAnswer.mockRejectedValue(
        Object.assign(
          new Error('Selected library is no longer valid for this policy question'),
          { statusCode: 400, code: 'invalid_policy_option' }
        )
      );

      const response = await request(app)
        .post('/api/classification/pending/6/resolve')
        .send({
          library_id: 60
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('Selected library is no longer valid for this policy question');
    });
  });

  describe('GET /pending', () => {
    test.each(['9007199254740993', '9223372036854775807'])('projects an answer bound to exact History ID %s', async id => {
      clarificationService.getPendingClassifications.mockResolvedValueOnce([{
        id, title: 'Large pending classification', media_type: 'movie', policy_question: normalizedPolicyQuestion(),
      }]);
      const { body } = await request(app).get('/api/classification/pending').expect(200);
      expect(body.items).toMatchObject([{ id, policy_question_answer: { candidate_item: { classification_id: id } } }]);
    });
    test('returns pending items and preserves stale policy-question flags', async () => {
      clarificationService.getPendingClassifications.mockResolvedValueOnce([{
        id: 101,
        title: 'The Lost Forest',
        status: 'awaiting_decision',
        policy_question: {
          question: 'Which library should this go to?',
          options: [{ label: 'Movies', library_id: 8 }]
        },
        policy_question_stale: true,
        policy_question_stale_reason: 'policy_context_changed',
        policy_question_current_context_version: '2026-03-15T00:00:00.000Z'
      }]);

      const response = await request(app)
        .get('/api/classification/pending');

      expect(response.status).toBe(200);
      expect(response.body.count).toBe(1);
      expect(response.body.items[0].policy_question.question).toBe('Which library should this go to?');
      expect(response.body.items[0].policy_question_stale).toBe(true);
      expect(response.body.items[0].policy_question_stale_reason).toBe('policy_context_changed');
      expect(response.body.items[0].policy_question_current_context_version).toBe('2026-03-15T00:00:00.000Z');
    });

    test('adds a bounded answer contract only for a current normalized question', async () => {
      clarificationService.getPendingClassifications.mockResolvedValueOnce([{
        id: 102,
        title: 'The Current Film',
        media_type: 'movie',
        status: 'awaiting_decision',
        policy_question: normalizedPolicyQuestion(),
        policy_question_stale: false,
      }]);

      const response = await request(app)
        .get('/api/classification/pending');

      expect(response.status).toBe(200);
      expect(response.body.items[0].policy_question_answer).toMatchObject({
        version: 'policy.runtime_question_answer.v1',
        candidate_item: { classification_id: 102 },
        candidate_destinations: [{ library_id: 8, library_name: 'Movies' }],
        learning: { eligible: false, tier: 'blocked' },
      });
    });

    describe('the reason for a question', () => {
      const stored = (id, row) => ({ classification_id: String(id), reason_code: null, score_version: null, result: null, request: { excluded: [] }, ...row });
      const scored = () => {
        const { status, scoreVersion, request: noted, result } = contentsRecord({ shares: [60, 40] });
        const renumbered = JSON.parse(JSON.stringify(result), (key, value) => (key === 'libraryId' ? [8, 9][value - 1] : value));
        return { status, score_version: scoreVersion, request: noted, result: renumbered };
      };
      const twoLibraries = () => normalizePolicyRuntimeQuestion({
        metadata: { media_type: 'movie' },
        libraries: [8, 9].map(id => ({ id, name: `Invented library ${id}`, media_type: 'movie', is_active: true })),
        policyResult: { ranked: [{ library_id: 8, score: 90 }, { library_id: 9, score: 70 }] },
      });
      const item = (id, change) => ({ id, title: `Invented ${id}`, media_type: 'movie', status: 'awaiting_decision', policy_question: twoLibraries(), ...change });
      const nativeQuestion = {
        version: 'policy.runtime_question_persistence.v1', question: 'Is this the right destination?',
        runtimeQuestion: { contractVersion: 'policy.runtime_question_reduction.v1' },
        runtimeQuestionReductionPlan: { version: 'policy.runtime_question_reduction.v1' },
        options: [{ label: 'Resolve current item', outcomeId: 'resolve_current_item', library_id: 8 }, { label: 'Do not learn', outcomeId: 'do_not_learn' }],
        meta: { runtime_question_persistence: { destinationLibraryId: 8, destinationLibraryName: 'Invented library 8' } },
      };
      const items = [item(201), item('9007199254740993'), item(203, { policy_question: normalizedPolicyQuestion() }),
        item(204, { policy_question: nativeQuestion }), item(205, { policy_question_stale: true }), item(206, { policy_question: null }),
        item(207, { metadata: { classification_details: { routing: 'library_paused' } } }), item(208, { policy_question: { question: 'Old?', options: [] } })];
      const list = async (rowFor) => {
        clarificationService.getPendingClassifications.mockResolvedValueOnce(structuredClone(items));
        db.query.mockImplementation(async (sql, [ids] = []) => ({
          rows: sql.includes('classification_contents_scores') ? rowFor && ids.map(id => stored(id, rowFor())) : [] }));
        return (await request(app).get('/api/classification/pending').expect(200)).body.items;
      };

      test('never changes the answer contract, also not when the score arrives', async () => {
        const expected = items.map(value => buildPolicyRuntimeQuestionAnswerContract({ classification: value, question: value.policy_question,
          isStale: value.policy_question_stale === true }));
        const before = await list(null), waiting = await list(() => ({ status: 'pending' })), after = await list(scored);
        for (const listed of [before, waiting, after]) {
          expect(listed.map(value => value.policy_question_answer)).toEqual(JSON.parse(JSON.stringify(expected)));
          expect(listed.map(({ policy_question_reason: _reason, ...rest }) => rest)).toEqual(before.map(({ policy_question_reason: _reason, ...rest }) => rest));
        }
        const read = (listed, field) => listed.map(({ policy_question_reason: reason }) => reason?.[field] ?? null);
        expect(read(before, 'reason')).toEqual(['not_strong_enough', 'not_strong_enough', 'not_strong_enough', 'not_strong_enough', null, null, 'library_paused', null]);
        expect(read(before, 'source').filter(Boolean)).toEqual(Array(5).fill('current_scoring'));
        expect(read(waiting, 'score_state').filter(Boolean)).toEqual(Array(5).fill('waiting'));
        expect(read(waiting, 'headline')).toEqual(read(before, 'headline'));
        expect(read(after, 'reason')).toEqual([...Array(4).fill('close_candidates'), null, null, 'library_paused', null]);
        after.filter(value => value.policy_question_reason).forEach((value) => {
          const ids = candidates => candidates.map(({ library_id: id }) => id);
          expect(ids(value.policy_question_reason.candidates)).toEqual(ids(value.policy_question_answer.candidate_destinations));
          expect(JSON.stringify(value.policy_question_answer)).not.toContain('placement_question_reason');
        });
      });

      test('never fails the list', async () => {
        const failing = await list(() => { throw new Error('relation missing'); });
        expect(failing).toHaveLength(8);
        expect(failing[0].policy_question_reason).toMatchObject({ reason: 'not_strong_enough', score_state: 'none' });
      });
    });

    describe('automatic re-run status', () => {
      const lastRun = {
        last_run_at: '2026-12-19T03:00:00.000Z', outcome_id: 'completed', selected: 2, queued: 2, skipped: 0, failed: 0,
      };
      function pendingApp(readStaleRerunProgress, logger = { warn: jest.fn() },
        readRetryResultCheck = jest.fn().mockResolvedValue(null)) {
        const pendingRouter = express.Router();
        registerPendingRoutes(pendingRouter, {
          db, clarificationService, classificationService, logger, readStaleRerunProgress, readRetryResultCheck,
        });
        const pendingApp = express();
        pendingApp.use(pendingRouter);
        pendingApp.use(errorHandler);
        return { pendingApp, logger };
      }

      test('includes the saved result with the threshold', async () => {
        clarificationService.getPendingClassifications.mockResolvedValueOnce([]);
        const reader = jest.fn().mockResolvedValue(lastRun);
        const { pendingApp: target } = pendingApp(reader);
        const { body } = await request(target).get('/pending').expect(200);
        expect(body).toEqual({
          count: 0, items: [], automatic_rerun: { threshold_days: STALE_AWAITING_DECISION_DAYS, last_run: lastRun },
          rerun_result_check: { last_run: null },
        });
        expect(reader).toHaveBeenCalledWith(db);
      });

      test('includes the saved re-run result check, and a failed read never fails the list', async () => {
        const checkRun = { last_run_at: '2026-12-19T03:15:00.000Z', outcome_id: 'completed', selected: 59,
          linked: 6, no_record: 0, not_linked: 53, reopened: 0, deferred: 0 };
        clarificationService.getPendingClassifications.mockResolvedValueOnce([]);
        const checkReader = jest.fn().mockResolvedValue(checkRun);
        const recorded = pendingApp(jest.fn().mockResolvedValue(null), undefined, checkReader);
        const { body } = await request(recorded.pendingApp).get('/pending').expect(200);
        expect(body.rerun_result_check).toEqual({ last_run: checkRun });
        expect(checkReader).toHaveBeenCalledWith(db);

        clarificationService.getPendingClassifications.mockResolvedValueOnce([{ id: 7, status: 'awaiting_decision' }]);
        const failing = pendingApp(jest.fn().mockResolvedValue(null), { warn: jest.fn() },
          jest.fn().mockRejectedValue(new Error('relation missing')));
        const failed = await request(failing.pendingApp).get('/pending').expect(200);
        expect(failed.body).toMatchObject({ count: 1, rerun_result_check: null,
          automatic_rerun: { threshold_days: STALE_AWAITING_DECISION_DAYS, last_run: null } });
        expect(failing.logger.warn).toHaveBeenCalledWith('Re-run result check status unavailable', {
          reasonId: 'retry_result_check_progress_read_failed',
        });
        expect(JSON.stringify(failing.logger.warn.mock.calls)).not.toContain('relation missing');
      });

      test('tells a check that never ran from a saved row that cannot be shown', async () => {
        const read = rows => () => readRetryResultCheckProgress({ query: jest.fn().mockResolvedValue({ rows }) });
        clarificationService.getPendingClassifications.mockResolvedValueOnce([]);
        const never = pendingApp(jest.fn().mockResolvedValue(null), undefined, read([]));
        expect((await request(never.pendingApp).get('/pending').expect(200)).body.rerun_result_check)
          .toEqual({ last_run: null });

        clarificationService.getPendingClassifications.mockResolvedValueOnce([]);
        const malformed = pendingApp(jest.fn().mockResolvedValue(null), { warn: jest.fn() }, read([{
          last_run_at: new Date('2026-12-19T03:15:00.000Z'), outcome_id: 'completed', selected_count: 1,
          linked_count: 1, no_record_count: 0, not_linked_count: 0, reopened_count: 0, deferred_count: 1,
        }]));
        expect((await request(malformed.pendingApp).get('/pending').expect(200)).body.rerun_result_check).toBeNull();
        expect(malformed.logger.warn).toHaveBeenCalledWith('Re-run result check status unavailable', {
          reasonId: 'retry_result_check_progress_read_failed',
        });
      });

      test('reports a run that was never recorded as a null last run', async () => {
        clarificationService.getPendingClassifications.mockResolvedValueOnce([]);
        const { pendingApp: target } = pendingApp(jest.fn().mockResolvedValue(null));
        const { body } = await request(target).get('/pending').expect(200);
        expect(body.automatic_rerun).toEqual({ threshold_days: STALE_AWAITING_DECISION_DAYS, last_run: null });
      });

      test('a failed read returns null and never fails the list', async () => {
        clarificationService.getPendingClassifications.mockResolvedValueOnce([{ id: 7, status: 'awaiting_decision' }]);
        const { pendingApp: target, logger } = pendingApp(jest.fn().mockRejectedValue(new Error('relation missing')));
        const { body } = await request(target).get('/pending').expect(200);
        expect(body).toMatchObject({ count: 1, automatic_rerun: null });
        expect(logger.warn).toHaveBeenCalledWith('Automatic re-run status unavailable', {
          reasonId: 'stale_decision_rerun_progress_read_failed',
        });
        expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('relation missing');
      });
    });
  });

  describe('POST /retry', () => {
    test('returns 400 when classificationIds is missing', async () => {
      const response = await request(app)
        .post('/api/classification/retry')
        .send({});

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('classificationIds must be an array');
      expect(classificationRetryService.retryClassifications).not.toHaveBeenCalled();
    });

    test('returns 400 when classificationIds is empty', async () => {
      const response = await request(app)
        .post('/api/classification/retry')
        .send({ classificationIds: [] });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('classificationIds must contain at least one id');
      expect(classificationRetryService.retryClassifications).not.toHaveBeenCalled();
    });

    test('returns 400 when classificationIds includes invalid values', async () => {
      const response = await request(app)
        .post('/api/classification/retry')
        .send({ classificationIds: [1, 'invalid'] });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('classificationIds must contain positive safe integer numbers or canonical decimal strings from 1 to 9223372036854775807');
      expect(classificationRetryService.retryClassifications).not.toHaveBeenCalled();
    });

    test('rejects retry requests that attempt to purge learning evidence', async () => {
      const response = await request(app)
        .post('/api/classification/retry')
        .send({
          classificationIds: [201, 202],
          options: { purgeLearning: true }
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe(
        'Retry does not purge learning evidence; use an authorized evidence command instead',
      );
      expect(classificationRetryService.retryClassifications).not.toHaveBeenCalled();
    });

    test('queues retries without changing learning evidence or trusting client retry source overrides', async () => {
      classificationRetryService.retryClassifications.mockResolvedValueOnce({
        correlationId: 'corr-default-preserve',
        requested: 1,
        queued: 1,
        skipped: 0,
        failed: 0,
        results: [
          { classificationId: 204, queued: true, reasonCode: 'queued', taskId: 9014 }
        ]
      });

      const response = await request(app)
        .post('/api/classification/retry')
        .send({
          classificationIds: [204],
          taskSource: 'retry_queue',
          options: { taskSource: 'historic_route_safety_refresh', force: true, resetRetryBudget: false },
        });

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        success: true,
        requested: 1,
        queued: 1
      });
      expect(classificationRetryService.retryClassifications).toHaveBeenCalledWith(
        expect.objectContaining({
          classificationIds: [204],
          actor: 'admin'
        })
      );
      const [argumentsPassed] = classificationRetryService.retryClassifications.mock.calls[0];
      expect(argumentsPassed).not.toHaveProperty('taskSource');
      expect(argumentsPassed).not.toHaveProperty('options');
      expect(argumentsPassed).not.toHaveProperty('retryEligibilityCheck');
    });

    test('blocks read-only API keys via requireReadWrite', async () => {
      const appWithReadOnlyKey = express();
      appWithReadOnlyKey.use(express.json());
      appWithReadOnlyKey.use((req, _res, next) => {
        req.apiKey = { permissions: 'read_only' };
        next();
      });
      appWithReadOnlyKey.use('/api/classification', buildClassificationRouter());
      appWithReadOnlyKey.use(errorHandler);

      const response = await request(appWithReadOnlyKey)
        .post('/api/classification/retry')
        .send({ classificationIds: [201] });

      expect(response.status).toBe(403);
      expect(response.body.error).toContain('requires read-write permissions');
      expect(classificationRetryService.retryClassifications).not.toHaveBeenCalled();
    });

    test('returns 400 for service validation failures', async () => {
      const { ValidationError } = await import('../utils/appError.mjs');
      classificationRetryService.retryClassifications.mockRejectedValueOnce(
        new ValidationError('classificationIds exceeds maximum batch size (100)')
      );

      const response = await request(app)
        .post('/api/classification/retry')
        .send({ classificationIds: [1] });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('classificationIds exceeds maximum batch size (100)');
    });

    test('returns 500 for unexpected errors', async () => {
      classificationRetryService.retryClassifications.mockRejectedValueOnce(new Error('db offline'));

      const response = await request(app)
        .post('/api/classification/retry')
        .send({ classificationIds: [201] });

      expect(response.status).toBe(500);
      expect(response.body.error).toBe('Internal Server Error');
      expect(response.body.message).toBe('db offline');
    });
  });

  describe('POST /api/classification/corrections authorization', () => {
    test('blocks read-only API keys before a manual correction can mutate state', async () => {
      const appWithReadOnlyKey = express();
      appWithReadOnlyKey.use(express.json());
      appWithReadOnlyKey.use((req, _res, next) => {
        req.apiKey = { permissions: 'read_only' };
        next();
      });
      appWithReadOnlyKey.use('/api/classification', buildClassificationRouter());
      appWithReadOnlyKey.use(errorHandler);

      const response = await request(appWithReadOnlyKey)
        .post('/api/classification/corrections')
        .send({ classification_id: 201, corrected_library_id: 8 });

      expect(response.status).toBe(403);
      expect(response.body.error).toContain('requires read-write permissions');
    });
  });

  describe('GET /api/classification/pending/count', () => {
    test('counts exactly the Needs Attention list predicate, with no age window', async () => {
      db.query.mockResolvedValueOnce({ rows: [{ count: '3' }] });

      const response = await request(app)
        .get('/api/classification/pending/count');

      expect(response.status).toBe(200);
      expect(response.body.count).toBe(3);

      const [sql, params] = db.query.mock.calls[0];
      expect(sql).toContain(needsAttentionStatusSql('ch'));
      expect(needsAttentionStatusSql('ch')).toBe("ch.status IN ('awaiting_decision', 'pending_retry')");
      expect(sql).not.toMatch(/INTERVAL|NOW\(\)/i);
      expect(params).toBeUndefined();
    });

    test('returns 500 on database error', async () => {
      db.query.mockRejectedValueOnce(new Error('DB error'));

      const response = await request(app)
        .get('/api/classification/pending/count');

      expect(response.status).toBe(500);
    });
  });

  describe('GET /second-pass-evaluation', () => {
    test('returns default cohort report with normalized rates', async () => {
      db.query.mockResolvedValueOnce({
        rows: [
          {
            cohort: 'baseline',
            total: 20,
            linked_outcomes: 8,
            verified: 3,
            corrected: 2,
            resolved: 1,
            retried: 2,
            first_verified: 2,
            first_corrected: 3,
            first_resolved: 1,
            first_retried: 1,
            multi_step_outcomes: 2
          },
          {
            cohort: 'pass2_adopted',
            total: 10,
            linked_outcomes: 6,
            verified: 4,
            corrected: 1,
            resolved: 0,
            retried: 1,
            first_verified: 5,
            first_corrected: 0,
            first_resolved: 0,
            first_retried: 1,
            multi_step_outcomes: 3
          }
        ]
      });

      const response = await request(app)
        .get('/api/classification/second-pass-evaluation?days=14');

      expect(response.status).toBe(200);
      expect(db.query).toHaveBeenCalledWith(
        expect.stringContaining('WITH classified AS'),
        [14]
      );
      expect(response.body.windowDays).toBe(14);
      expect(response.body.totals).toMatchObject({
        total: 30,
        linkedOutcomes: 14,
        verified: 7,
        corrected: 3,
        resolved: 1,
        retried: 3,
        multiStepOutcomes: 5,
        firstOutcomeBreakdown: {
          verified: 7,
          corrected: 3,
          resolved: 1,
          retried: 2
        },
        latestOutcomeBreakdown: {
          verified: 7,
          corrected: 3,
          resolved: 1,
          retried: 3
        }
      });
      expect(response.body.totals.perTotal.linkedOutcomeRate).toBe(0.4667);
      expect(response.body.totals.perLinkedOutcome.correctedRate).toBe(0.2143);
      expect(response.body.totals.correctedRate).toBe(0.2143);
      expect(response.body.cohorts).toHaveLength(3);
      expect(response.body.cohorts[0]).toMatchObject({
        cohort: 'baseline',
        total: 20,
        linkedOutcomes: 8,
        multiStepOutcomes: 2,
        correctedRate: 0.25,
        firstOutcomeBreakdown: {
          verified: 2,
          corrected: 3,
          resolved: 1,
          retried: 1
        },
        latestOutcomeBreakdown: {
          verified: 3,
          corrected: 2,
          resolved: 1,
          retried: 2
        },
        perTotal: {
          linkedOutcomeRate: 0.4
        },
        perLinkedOutcome: {
          correctedRate: 0.25
        }
      });
      expect(response.body.cohorts[1]).toMatchObject({
        cohort: 'pass2_not_adopted',
        total: 0,
        linkedOutcomes: 0,
        correctedRate: 0
      });
      expect(response.body.cohorts[2]).toMatchObject({
        cohort: 'pass2_adopted',
        total: 10,
        linkedOutcomes: 6,
        multiStepOutcomes: 3,
        verifiedRate: 0.6667,
        firstOutcomeBreakdown: {
          verified: 5,
          corrected: 0,
          resolved: 0,
          retried: 1
        },
        perLinkedOutcome: {
          verifiedRate: 0.6667
        }
      });
    });

    test('clamps invalid days and returns 500 on query failure', async () => {
      db.query.mockRejectedValueOnce(new Error('db offline'));

      const response = await request(app)
        .get('/api/classification/second-pass-evaluation?days=bad');

      expect(response.status).toBe(500);
      expect(db.query).toHaveBeenCalledWith(
        expect.any(String),
        [30]
      );
      expect(response.body.error).toBe('Internal Server Error');
      expect(response.body.message).toBe('db offline');
    });
  });
});
