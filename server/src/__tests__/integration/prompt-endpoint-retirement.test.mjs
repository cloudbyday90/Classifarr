/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest, beforeAll, beforeEach, afterEach, test, expect } from '@jest/globals';
import request from 'supertest';
import { createIntegrationDatabaseModuleMock, getPool } from './setup.mjs';
import { createMountedTestApp } from '../helpers/setupRouteTest.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());
const { router } = await import('../../routes/prompts.mjs');
const { authenticateToken } = await import('../../middleware/auth.mjs');
const { generateAccessToken, generateScopedAccessToken } = await import('../../services/auth.mjs');
const app = createMountedTestApp({ basePath: '/api/prompts', router, middleware: [authenticateToken] });
let db, libraryId, policyId, classificationId;
let adminToken, userToken, scopedToken;

beforeAll(async () => {
    const admin = { id: 1, username: 'prompt-fixture-admin', role: 'admin' };
    adminToken = await generateAccessToken(admin);
    userToken = await generateAccessToken({ id: 2, username: 'prompt-fixture-user', role: 'user' });
    scopedToken = await generateScopedAccessToken(admin);
});

beforeEach(async () => {
    db = getPool();
    libraryId = (await db.query(`INSERT INTO libraries(name,external_id,media_type)
        VALUES('Prompt movies','prompt-primary','movie') RETURNING id`)).rows[0].id;
    policyId = (await db.query(`INSERT INTO library_policies(library_id,name) VALUES($1,'Prompt policy') RETURNING id`,
        [libraryId])).rows[0].id;
    classificationId = (await db.query(`INSERT INTO classification_history(tmdb_id,media_type,title,metadata,confidence,status,
        method,library_id,pending_reason)
        VALUES(603,'movie','Prompt fixture',$1,65,'completed','policy_auto',$2,NULL) RETURNING id`,
    [JSON.stringify({ genres: ['Action'], classification_details: {
        ranked_candidates: [{ library_id: libraryId, library_name: 'Prompt movies', policy_id: policyId, score: 65 }],
        scores: { preset: 65 },
    } }), libraryId])).rows[0].id;
});

afterEach(async () => {
    await db.query('DELETE FROM classification_history WHERE title=$1', ['Prompt fixture']);
    await db.query('DELETE FROM library_policies WHERE id=$1', [policyId]);
    await db.query('DELETE FROM libraries WHERE id=$1', [libraryId]);
});

const bearer = token => ({ Authorization: `Bearer ${token}` });
async function snapshot() {
    return {
        classifications: (await db.query('SELECT * FROM classification_history WHERE title=$1 ORDER BY id', ['Prompt fixture'])).rows,
        feedback: (await db.query('SELECT * FROM policy_feedback_log ORDER BY id')).rows,
        receipts: (await db.query('SELECT * FROM policy_feedback_sources ORDER BY classification_id')).rows,
        patterns: (await db.query('SELECT * FROM discovered_patterns ORDER BY id')).rows,
        stats: (await db.query('SELECT * FROM policy_learning_stats ORDER BY policy_id')).rows,
    };
}

test.each(['pending', 'batch'])('GET %s is retired for every signed-in reader', async path => {
    await request(app).get(`/api/prompts/${path}`).expect(401);
    for (const token of [userToken, adminToken]) {
        const response = await request(app).get(`/api/prompts/${path}?limit=5`).set(bearer(token))
            .expect('Cache-Control', 'no-store').expect(410);
        expect(response.body).toEqual({
            error: 'This prompt queue endpoint is retired. Open the Classifarr Command Center to review items that need a decision.',
            code: 'prompt_queue_retired',
        });
        expect(response.headers.location).toBeUndefined();
    }
});

test('responses are retired after the existing authority checks and never change state', async () => {
    const url = `/api/prompts/${classificationId}/respond`;
    const body = { selectedLibraryId: libraryId, selectedPolicyId: policyId,
        patternActions: [{ type: 'studio', value: 'Fixture Studio', targetLibraryId: libraryId }] };
    const before = await snapshot();
    await request(app).post(url).send(body).expect(401);
    await request(app).post(url).set(bearer(userToken)).send(body).expect(403);
    await request(app).post(url).set(bearer(scopedToken)).send(body).expect(403);
    for (const [target, payload] of [[url, body], [url, body], [url, {}], ['/api/prompts/invalid/respond', {}]]) {
        const response = await request(app).post(target).set(bearer(adminToken)).send(payload)
            .expect('Cache-Control', 'no-store').expect(410);
        expect(response.body).toEqual({
            error: 'This prompt response endpoint is retired. Open the Classifarr Command Center to review the item.',
            code: 'prompt_response_retired',
        });
    }
    expect(await snapshot()).toEqual(before);
});

test('the read-only explanation of a History row is kept', async () => {
    const detail = await request(app).get(`/api/prompts/${classificationId}`).set(bearer(userToken)).expect(200);
    expect(detail.body).toMatchObject({ success: true, data: { id: classificationId, prompt: expect.any(Object) } });
    await request(app).get('/api/prompts/9223372036854775807').set(bearer(userToken)).expect(404);
    await request(app).get('/api/prompts/042').set(bearer(userToken)).expect(400);
});
