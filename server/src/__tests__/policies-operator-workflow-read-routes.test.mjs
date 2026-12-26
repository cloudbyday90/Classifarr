import express from 'express';
import request from 'supertest';
import { jest } from '@jest/globals';
import { errorHandler } from '../middleware/errorHandler.mjs';
import {
  registerPolicyOperatorWorkflowReadRoutes,
} from '../routes/policiesRouteOperatorWorkflowRead.mjs';
import {
  createPolicyOperatorWorkflowReadService,
} from '../services/policyOperatorWorkflowReadService.mjs';

function createApp({ rows = [], mappingRows = [], presets = [] } = {}) {
  const workflowReadService = createPolicyOperatorWorkflowReadService({
    loadProfileEvidence: jest.fn().mockResolvedValue({ ok: false }),
  });
  const getWorkflow = jest.fn(options => workflowReadService.getWorkflow(options));
  const listPresets = jest.fn().mockResolvedValue(presets);
  const db = {
    query: jest.fn()
      .mockResolvedValueOnce({ rows })
      .mockResolvedValueOnce({ rows: mappingRows }),
  };
  const app = express();
  const router = express.Router();

  registerPolicyOperatorWorkflowReadRoutes(router, {
    db,
    listPresets,
    operatorWorkflowReadService: { getWorkflow },
  });
  app.use('/api/policies', router);
  app.use(errorHandler);

  return { app, db, getWorkflow, listPresets };
}

describe('policy operator workflow read routes', () => {
  test('reads the library, mapping, and bounded workflow display projection', async () => {
    const { app, db, getWorkflow } = createApp({
      rows: [{ id: 6, name: 'Animated Movies', media_type: 'movie' }],
      mappingRows: [{
        arr_type: 'radarr',
        arr_config_id: 4,
        arr_root_folder_path: '/movies/animated',
      }],
    });

    const response = await request(app)
      .get('/api/policies/operator-workflow/libraries/6')
      .expect(200);

    expect(response.body).toEqual(expect.objectContaining({
      version: 'policy.operator_workflow_read.v4',
      statusId: 'profile_unavailable',
      rawPayloadExposed: false,
      authority: {
        displayProjection: true,
        automationDecision: false,
        policyPersistence: false,
        routingExecution: false,
      },
    }));
    expect(db.query).toHaveBeenCalledTimes(2);
    expect(getWorkflow).toHaveBeenCalledWith({
      library: { id: 6, name: 'Animated Movies', media_type: 'movie' },
      routing: {
        configured: true,
        routeReady: true,
        targetName: 'radarr library mapping',
      },
    });
  });

  test('suggests the same values whatever the library is called', async () => {
    const presets = [{ id: 44, key: 'holiday', name: 'Holiday', signals: { keywords: { require_any: ['Christmas'] } } }];
    const projections = [];
    for (const name of ['Holiday Movies', 'Holiday', 'Archive 7']) {
      const { app, listPresets } = createApp({ rows: [{ id: 6, name, media_type: 'movie' }], presets });
      const response = await request(app).get('/api/policies/operator-workflow/libraries/6').expect(200);
      projections.push(response.body.observedProfile.intentSignalProjection);
      expect(listPresets).not.toHaveBeenCalled();
    }

    expect(projections[0].options).toEqual([]);
    expect(projections[1]).toEqual(projections[0]);
    expect(projections[2]).toEqual(projections[0]);
  });

  test('keeps unmapped libraries read-only and reports invalid or missing libraries safely', async () => {
    const { app, getWorkflow } = createApp({
      rows: [{ id: 6, name: 'Animated Movies', media_type: 'movie' }],
      mappingRows: [],
    });

    await request(app)
      .get('/api/policies/operator-workflow/libraries/6')
      .expect(200);
    expect(getWorkflow).toHaveBeenCalledWith(expect.objectContaining({
      routing: {
        configured: false,
        routeReady: false,
        targetName: null,
      },
    }));

    const invalid = createApp();
    await request(invalid.app)
      .get('/api/policies/operator-workflow/libraries/not-a-number')
      .expect(400);
    expect(invalid.db.query).not.toHaveBeenCalled();

    const missing = createApp({ rows: [] });
    await request(missing.app)
      .get('/api/policies/operator-workflow/libraries/6')
      .expect(404);
    expect(missing.getWorkflow).not.toHaveBeenCalled();
  });
});
