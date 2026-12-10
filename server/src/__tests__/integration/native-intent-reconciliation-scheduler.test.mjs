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

import { randomUUID } from 'node:crypto';
import { jest } from '@jest/globals';
import { createIntegrationDatabaseModuleMock, getPool } from './setup.mjs';

// The pool-exhaustion regression must use the real database wrapper (pool,
// acquisition retries, session advisory lock). Load it once, then restore the
// suite substitute so every default database import in this file, including
// the scheduler test, keeps using the isolated suite pool.
jest.unstable_unmockModule('../../config/database.mjs');
const { createDatabaseModule, DB_ADVISORY_LOCKS: REAL_DB_ADVISORY_LOCKS } =
    await import('../../config/database.mjs');
jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

let db;

const POOL_EXHAUSTION_POOL_MAX = 3;

function createSmallRealDatabase() {
    const config = getPool().options;
    return createDatabaseModule({
        loggerFactory: () => ({ info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() }),
        environment: {
            POSTGRES_HOST: config.host,
            POSTGRES_PORT: String(config.port),
            POSTGRES_DB: config.database,
            POSTGRES_USER: config.user,
            POSTGRES_PASSWORD: config.password,
            POSTGRES_POOL_MAX: String(POOL_EXHAUSTION_POOL_MAX),
            POSTGRES_CONN_TIMEOUT_MS: '200',
            POSTGRES_CONNECT_RETRY_DELAY_MS: '10',
        },
    });
}

async function countRows(table) {
    // Fixed table names from this test only.
    const result = await db.query(`SELECT COUNT(*)::int AS count FROM ${table}`);
    return result.rows[0].count;
}

async function readControl() {
    const result = await db.query(
        `SELECT circuit_state, failure_count, last_failure_category
         FROM policy_native_intent_reconciliation_controls
         WHERE control_id = 1`,
    );
    return result.rows[0];
}

async function advisoryLockIsFree(lockKey) {
    const client = await db.connect();
    try {
        const result = await client.query('SELECT pg_try_advisory_lock($1) AS acquired', [lockKey]);
        if (result.rows[0].acquired === true) {
            await client.query('SELECT pg_advisory_unlock($1)', [lockKey]);
            return true;
        }
        return false;
    } finally {
        client.release();
    }
}

async function createReadyLegacyPolicy() {
    const suffix = randomUUID().replaceAll('-', '');
    const library = await db.query(
        `INSERT INTO libraries (external_id, name, media_type)
         VALUES ($1, $2, 'movie')
         RETURNING id`,
        [`native-reconciliation-${suffix}`, `Native Reconciliation ${suffix}`],
    );
    const libraryId = library.rows[0].id;
    const policy = await db.query(
        `INSERT INTO library_policies (library_id, name)
         VALUES ($1, $2)
         RETURNING id`,
        [libraryId, `Family Policy ${suffix}`],
    );
    const preset = await db.query(
        `INSERT INTO content_presets (
           key, name, description, category, signals, is_system, display_order
         )
         VALUES ($1, $2, $3, 'integration_test', $4::jsonb, TRUE, 0)
         RETURNING id`,
        [
            `family-${suffix}`,
            `Family ${suffix}`,
            'Scheduler-owned legacy policy conversion fixture.',
            JSON.stringify({ genres: { require_any: ['Family'] } }),
        ],
    );
    await db.query(
        `INSERT INTO policy_presets (policy_id, preset_id, weight, sort_order)
         VALUES ($1, $2, 1, 0)`,
        [policy.rows[0].id, preset.rows[0].id],
    );

    return {
        libraryId,
        policyId: policy.rows[0].id,
        presetId: preset.rows[0].id,
    };
}

beforeAll(() => {
    db = getPool();
});

describe('Native intent reconciliation scheduler integration', () => {
    it('converts a ready legacy policy through the scheduler without a client apply request', async () => {
        const fixture = await createReadyLegacyPolicy();
        const before = await db.query(
            'SELECT COUNT(*)::int AS count FROM policy_intents WHERE policy_id = $1',
            [fixture.policyId],
        );
        expect(before.rows[0].count).toBe(0);

        const { schedulerService } = await import('../../services/scheduler.mjs');
        const { nativeIntentReconciliationService } =
            await import('../../services/nativeIntentReconciliationService.mjs');
        const { DB_ADVISORY_LOCKS } = await import('../../config/database.mjs');

        const scheduled = await schedulerService.runScheduledTask(
            'native-intent-reconciliation-integration',
            () => nativeIntentReconciliationService.run(),
            DB_ADVISORY_LOCKS.NATIVE_INTENT_RECONCILIATION,
        );

        expect(scheduled).toBe(true);

        const intent = await db.query(
            `SELECT id, policy_id, library_id, active, source, inference_state, validation_status
             FROM policy_intents
             WHERE policy_id = $1`,
            [fixture.policyId],
        );
        expect(intent.rows).toEqual([
            expect.objectContaining({
                policy_id: fixture.policyId,
                library_id: fixture.libraryId,
                active: true,
                source: 'native_intent',
                inference_state: 'inferred',
                validation_status: 'valid',
            }),
        ]);
        const intentId = intent.rows[0].id;

        const [rules, templates, snapshots, events, ledger, states] = await Promise.all([
            db.query(
                `SELECT intent_role, collection, signal_type, operator, "values"
                 FROM policy_intent_rules
                 WHERE intent_id = $1`,
                [intentId],
            ),
            db.query(
                `SELECT preset_id, link_state
                 FROM policy_intent_template_applications
                 WHERE intent_id = $1`,
                [intentId],
            ),
            db.query(
                `SELECT policy_id, payload_redacted
                 FROM policy_intent_rollback_snapshots
                 WHERE intent_id = $1`,
                [intentId],
            ),
            db.query(
                `SELECT event_type, actor_type, reason_code, metadata->>'actorSourceId' AS actor_source_id
                 FROM policy_intent_migration_events
                 WHERE policy_id = $1
                 ORDER BY id`,
                [fixture.policyId],
            ),
            db.query(
                `SELECT run.run_state, run.source_status_id, run.converted_count,
                        outcome.policy_id, outcome.outcome_state, outcome.reason_id
                 FROM policy_native_intent_reconciliation_runs run
                 JOIN policy_native_intent_reconciliation_outcomes outcome ON outcome.run_id = run.id
                 WHERE outcome.policy_id = $1
                 ORDER BY run.id DESC
                 LIMIT 1`,
                [fixture.policyId],
            ),
            db.query(
                `SELECT COUNT(*)::int AS count
                 FROM policy_native_intent_reconciliation_states
                 WHERE policy_id = $1`,
                [fixture.policyId],
            ),
        ]);

        expect(rules.rows).toEqual(expect.arrayContaining([
            expect.objectContaining({
                intent_role: 'purpose',
                collection: 'purpose',
                signal_type: 'genres',
                operator: 'require_any',
                values: { require_any: ['Family'] },
            }),
        ]));
        expect(templates.rows).toEqual([
            expect.objectContaining({
                preset_id: fixture.presetId,
                link_state: 'applied',
            }),
        ]);
        expect(snapshots.rows).toEqual([
            expect.objectContaining({
                policy_id: fixture.policyId,
                payload_redacted: false,
            }),
        ]);
        expect(events.rows.map(event => event.event_type)).toEqual([
            'conversion_started',
            'rollback_snapshot_created',
            'conversion_applied',
        ]);
        expect(events.rows).toEqual(expect.arrayContaining([
            expect.objectContaining({
                actor_type: 'reconciler',
                reason_code: 'native_intent_reconciliation',
                actor_source_id: 'native_intent_reconciliation',
            }),
        ]));
        expect(ledger.rows).toEqual([
            expect.objectContaining({
                run_state: 'applied',
                source_status_id: 'applied',
                converted_count: 1,
                policy_id: fixture.policyId,
                outcome_state: 'applied',
                reason_id: 'conversion_applied',
            }),
        ]);
        expect(states.rows[0].count).toBe(0);
    });

    it('records a classified failed run when the pool cannot supply a connection, then recovers', async () => {
        const fixture = await createReadyLegacyPolicy();
        const [
            { NativeIntentReconciliationService },
            { NativeIntentReconciliationExecutionService },
            { NativeIntentReconciliationLifecycleService },
            { NativeIntentReconciliationControlService },
            { NativeIntentReconciliationLedgerService },
            { NativeIntentReconciliationStateService },
        ] = await Promise.all([
            import('../../services/nativeIntentReconciliationService.mjs'),
            import('../../services/nativeIntentReconciliationExecutionService.mjs'),
            import('../../services/nativeIntentReconciliationLifecycleService.mjs'),
            import('../../services/nativeIntentReconciliationControlService.mjs'),
            import('../../services/nativeIntentReconciliationLedgerService.mjs'),
            import('../../services/nativeIntentReconciliationStateService.mjs'),
        ]);
        const lockKey = REAL_DB_ADVISORY_LOCKS.NATIVE_INTENT_RECONCILIATION;
        const realDb = createSmallRealDatabase();
        let exhaustNextGateRead = true;
        let gateReadError = null;
        let poolDuringGateRead = null;
        const dbClient = {
            ...realDb,
            // Models the scheduler burst: the remaining pooled clients are
            // checked out (in open transactions) only while the restore-gate
            // read waits, and the stall clears when that read gives up.
            query: async (text, params) => {
                const gateRead = typeof text === 'string' &&
                    text.includes('policy_native_intent_reconciliation_restore_gates');
                if (!gateRead || !exhaustNextGateRead) {
                    return realDb.query(text, params);
                }
                exhaustNextGateRead = false;
                const holders = [];
                try {
                    while (holders.length < POOL_EXHAUSTION_POOL_MAX - 1) {
                        const holder = await realDb.pool.connect();
                        holders.push(holder);
                        await holder.query('BEGIN');
                    }
                    poolDuringGateRead = {
                        total: realDb.pool.totalCount,
                        idle: realDb.pool.idleCount,
                    };
                    return await realDb.query(text, params);
                } catch (error) {
                    gateReadError = error;
                    throw error;
                } finally {
                    for (const holder of holders) {
                        await holder.query('ROLLBACK');
                        holder.release();
                    }
                }
            },
        };
        const logger = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
        const lifecycleService = new NativeIntentReconciliationLifecycleService({
            db: dbClient,
            loggerInstance: logger,
        });
        const executionService = new NativeIntentReconciliationExecutionService({
            dbClient,
            lifecycleService,
            stateService: new NativeIntentReconciliationStateService({ db: dbClient, loggerInstance: logger }),
            loggerInstance: logger,
        });
        const service = new NativeIntentReconciliationService({
            dbClient,
            runApplyGate: executionService.run.bind(executionService),
            controlService: new NativeIntentReconciliationControlService({
                db: dbClient,
                lifecycleService,
                loggerInstance: logger,
            }),
            ledgerService: new NativeIntentReconciliationLedgerService({ db: dbClient, loggerInstance: logger }),
            alertService: {
                evaluateAndNotify: jest.fn().mockResolvedValue({ statusId: 'evaluated', rawPayloadExposed: false }),
            },
            loggerInstance: logger,
        });

        try {
            expect(await readControl()).toEqual(expect.objectContaining({
                circuit_state: 'closed',
                failure_count: 0,
            }));
            const before = {
                intents: await countRows('policy_intents'),
                states: await countRows('policy_native_intent_reconciliation_states'),
                holds: await countRows('policy_native_intent_reconciliation_holds'),
            };

            let failedResult;
            const failedLockRun = await realDb.withSessionAdvisoryLock(lockKey, async () => {
                failedResult = await service.run();
            });

            expect(failedLockRun).toBe(true);
            expect(poolDuringGateRead).toEqual({ total: POOL_EXHAUSTION_POOL_MAX, idle: 0 });
            expect(gateReadError).toBeInstanceOf(Error);
            expect(gateReadError.message).toBe('timeout exceeded when trying to connect');
            expect(gateReadError.code).toBeUndefined();
            expect(failedResult).toEqual(expect.objectContaining({
                statusId: 'failed',
                applied: false,
                operatorErrorIds: ['reconciliation_lifecycle_eligibility_failed'],
                failure: {
                    stageId: 'lifecycle_eligibility',
                    reasonId: 'reconciliation_lifecycle_eligibility_failed',
                    categoryId: 'transient_database',
                    systemFailureCategory: 'transient_database',
                    causeId: 'database_pool_acquire_timeout',
                    rawPayloadExposed: false,
                },
                ledger: expect.objectContaining({ statusId: 'persisted' }),
            }));
            expect(JSON.stringify(failedResult)).not.toContain('timeout exceeded');
            expect(logger.warn).toHaveBeenCalledWith(
                'Native intent reconciliation failed',
                expect.objectContaining({
                    correlationId: failedResult.correlationId,
                    failureStageId: 'lifecycle_eligibility',
                    failureCategory: 'transient_database',
                    systemFailureCategory: 'transient_database',
                    failureCauseId: 'database_pool_acquire_timeout',
                    ledgerStatusId: 'persisted',
                    rawPayloadExposed: false,
                }),
                { persistStack: false },
            );
            expect(logger.error.mock.calls).toEqual([]);
            expect(failedResult.control).toEqual(expect.objectContaining({
                circuitState: 'closed',
                failureCount: 1,
            }));

            const failedRuns = await db.query(
                `SELECT run.run_state, run.source_status_id, run.reason_id, run.candidate_count,
                        (SELECT COUNT(*)::int
                         FROM policy_native_intent_reconciliation_outcomes outcome
                         WHERE outcome.run_id = run.id) AS outcome_count
                 FROM policy_native_intent_reconciliation_runs run
                 WHERE run.run_key = $1`,
                [failedResult.correlationId],
            );
            expect(failedRuns.rows).toEqual([{
                run_state: 'failed',
                source_status_id: 'failed',
                reason_id: 'reconciliation_lifecycle_eligibility_failed',
                candidate_count: 0,
                outcome_count: 0,
            }]);
            expect({
                intents: await countRows('policy_intents'),
                states: await countRows('policy_native_intent_reconciliation_states'),
                holds: await countRows('policy_native_intent_reconciliation_holds'),
            }).toEqual(before);
            expect(await readControl()).toEqual({
                circuit_state: 'closed',
                failure_count: 1,
                last_failure_category: 'transient_database',
            });
            expect(await advisoryLockIsFree(lockKey)).toBe(true);

            let recoveredResult;
            const recoveredLockRun = await realDb.withSessionAdvisoryLock(lockKey, async () => {
                recoveredResult = await service.run();
            });

            expect(recoveredLockRun).toBe(true);
            expect(recoveredResult).toEqual(expect.objectContaining({
                statusId: 'applied',
                applied: true,
                ledger: expect.objectContaining({ statusId: 'persisted' }),
            }));
            expect(recoveredResult).not.toHaveProperty('failure');
            const recoveredRuns = await db.query(
                `SELECT run_state FROM policy_native_intent_reconciliation_runs WHERE run_key = $1`,
                [recoveredResult.correlationId],
            );
            expect(recoveredRuns.rows).toEqual([{ run_state: 'applied' }]);
            const fixtureIntents = await db.query(
                'SELECT active FROM policy_intents WHERE policy_id = $1',
                [fixture.policyId],
            );
            expect(fixtureIntents.rows).toEqual([{ active: true }]);
            expect(await readControl()).toEqual({
                circuit_state: 'closed',
                failure_count: 0,
                last_failure_category: null,
            });
            expect(await advisoryLockIsFree(lockKey)).toBe(true);
            expect(realDb.pool.waitingCount).toBe(0);
        } finally {
            await realDb.pool.end();
        }
    });

    it('persists emergency stop and resume within the control table constraints', async () => {
        const { NativeIntentReconciliationControlService } =
            await import('../../services/nativeIntentReconciliationControlService.mjs');
        const realDb = createSmallRealDatabase();
        const controlService = new NativeIntentReconciliationControlService({
            db: realDb,
            loggerInstance: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
        });
        const readRow = async () => (await db.query(
            `SELECT automation_enabled, circuit_state, opened_at, recovery_probe_started_at,
                    failure_window_started_at, manual_disabled_reason_id,
                    manual_disabled_at IS NOT NULL AS has_manual_disabled_at
             FROM policy_native_intent_reconciliation_controls
             WHERE control_id = 1`,
        )).rows[0];

        try {
            const stopped = await controlService.disableAutomation({
                dbClient: realDb,
                action: { actorId: 7, reasonCode: 'operator_incident' },
            });
            expect(stopped).toEqual(expect.objectContaining({ changed: true, reasonId: 'operator_incident' }));
            expect(await readRow()).toEqual({
                automation_enabled: false,
                circuit_state: 'closed',
                opened_at: null,
                recovery_probe_started_at: null,
                failure_window_started_at: null,
                manual_disabled_reason_id: 'operator_incident',
                has_manual_disabled_at: true,
            });

            const resumed = await controlService.resumeAutomation({
                dbClient: realDb,
                action: { actorId: 7, reasonCode: 'operator_resumed' },
            });
            expect(resumed).toEqual(expect.objectContaining({ changed: true }));
            expect(await readRow()).toEqual(expect.objectContaining({
                automation_enabled: true,
                circuit_state: 'closed',
                opened_at: null,
                failure_window_started_at: null,
                manual_disabled_reason_id: null,
                has_manual_disabled_at: false,
            }));
            const events = await db.query(
                `SELECT event_type, actor_type, actor_id
                 FROM policy_native_intent_reconciliation_control_events
                 WHERE event_type IN ('automation_disabled', 'automation_enabled')
                 ORDER BY id`,
            );
            expect(events.rows).toEqual([
                { event_type: 'automation_disabled', actor_type: 'operator', actor_id: 7 },
                { event_type: 'automation_enabled', actor_type: 'operator', actor_id: 7 },
            ]);
        } finally {
            await realDb.pool.end();
        }
    });
});
