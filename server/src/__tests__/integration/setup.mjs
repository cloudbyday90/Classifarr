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

import crypto from 'node:crypto';
import express from 'express';
import pg from 'pg';
import { jest } from '@jest/globals';
import { errorHandler } from '../../middleware/errorHandler.mjs';
import { ReconnectingPool, isLostConnection } from './helpers/reconnectingPool.mjs';
import { readRuntime } from './runtime.mjs';

const { types } = pg;
const UNRELEASED_CONNECTIONS_MS = 30_000;

types.setTypeParser(20, (val) => {
    if (val === null) return null;
    const num = parseInt(val, 10);
    return (num > Number.MAX_SAFE_INTEGER || num < Number.MIN_SAFE_INTEGER) ? val : num;
});

const verboseLogs = process.env.INTEGRATION_TEST_VERBOSE === 'true';
const log = (...args) => {
    if (verboseLogs) {
        // eslint-disable-next-line no-console -- verbose debug logging gated by env var
        console.log(...args);
    }
};

if (!process.env.API_KEY_ENCRYPTION_KEY) {
    process.env.API_KEY_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
}

let runtime;
let adminPool;
let pool;
let suiteDatabaseName;
let isTearingDown = false;

function quoteIdentifier(value) {
    return `"${String(value).replace(/"/g, '""')}"`;
}

function buildSuiteDatabaseName() {
    const suffix = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    return `classifarr_suite_${suffix}`;
}

function isExpectedTeardownError(error) {
    return Boolean(
        isTearingDown && error && (
            error.code === '57P01' ||
            /terminating connection due to administrator command/i.test(error.message || '')
        )
    );
}

function attachPoolErrorHandler(targetPool, label) {
    targetPool.on('error', (error) => {
        if (isExpectedTeardownError(error)) {
            log(`[integration-test] Ignoring ${label} pool error during teardown: ${error.message}`);
            return;
        }

        // eslint-disable-next-line no-console -- infrastructure error handler for unexpected pool errors
        console.error(`[integration-test] Unexpected ${label} pool error:`, error.message);
    });
}

async function dropSuiteDatabase() {
    if (!adminPool || !suiteDatabaseName) {
        return;
    }

    try {
        // This also ends the connections that are still open.
        await adminPool.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(suiteDatabaseName)} WITH (FORCE)`);
    } catch (error) {
        if (!isLostConnection(error)) throw error;
        // The tests of this file are over, and the container is removed with everything in it after the last file.
        process.stderr.write(`[integration-test] ${suiteDatabaseName} was not removed: ${error.message}\n`);
    }
}

function getPool() {
    if (!pool) {
        throw new Error('Integration test pool is not initialized yet');
    }

    return pool;
}

function createIntegrationDatabaseFacade() {
    const query = (text, params) => getPool().query(text, params);
    const poolProxy = {
        query: (...args) => getPool().query(...args),
        connect: (...args) => getPool().connect(...args),
        on: (...args) => getPool().on(...args),
        end: (...args) => getPool().end(...args),
    };
    const withTransaction = async (fn) => {
        const client = await getPool().connect();
        try {
            await client.query('BEGIN');
            const result = await fn(client);
            await client.query('COMMIT');
            return result;
        } catch (error) {
            try {
                await client.query('ROLLBACK');
            } catch (rbErr) {
                // eslint-disable-next-line no-console -- defensive logging for secondary ROLLBACK failure
                console.error('[integration-test] Rollback error:', rbErr.message);
            }
            throw error;
        } finally {
            client.release();
        }
    };
    const withSessionAdvisoryLock = async (lockKey, fn) => {
        const client = await getPool().connect();

        try {
            const result = await client.query(
                'SELECT pg_try_advisory_lock($1) AS acquired',
                [lockKey],
            );
            if (result.rows?.[0]?.acquired !== true) {
                return false;
            }

            try {
                await fn();
                return true;
            } finally {
                await client.query('SELECT pg_advisory_unlock($1)', [lockKey]);
            }
        } finally {
            client.release();
        }
    };

    return {
        query,
        pool: poolProxy,
        withTransaction,
        healthCheck: async () => ({ connected: true, responseTime: 0 }),
        tryAdvisoryLock: async () => true,
        withSessionAdvisoryLock,
        prewarmHnswIndexes: async () => ({ loaded: false, error: 'pg_prewarm not available in integration test environment' }),
        checkPgStatStatements: async () => ({ active: false, reason: 'skipped in integration test environment' }),
        DB_ADVISORY_LOCKS: {
            IDLE_BACKFILL: 1001,
            SCHEDULED_BACKFILL: 1002,
            MANUAL_BACKFILL: 1003,
            BACKFILL_OWNER: 1004,
            STARTUP_RESET: 1234567890,
            NATIVE_INTENT_RECONCILIATION: 2008,
            NATIVE_INTENT_RECONCILIATION_LEDGER_RETENTION: 2009,
            POST_UPGRADE_TASKS: 2020,
            RECLASSIFICATION_MOVE: 2021,
            RECLASSIFICATION_BATCH: 2022,
            OLLAMA_READINESS_BACKFILL: 2025,
            MANUAL_ROUTING_CHECK: 2028,
            EMBEDDING_TEXT_REBUILD: 2031,
        },
    };
}

function createIntegrationDatabaseModuleMock() {
  const facade = createIntegrationDatabaseFacade();

    return {
        default: facade,
        query: facade.query,
        pool: facade.pool,
        withTransaction: facade.withTransaction,
        healthCheck: facade.healthCheck,
        tryAdvisoryLock: facade.tryAdvisoryLock,
        withSessionAdvisoryLock: facade.withSessionAdvisoryLock,
        prewarmHnswIndexes: facade.prewarmHnswIndexes,
        checkPgStatStatements: facade.checkPgStatStatements,
        DB_ADVISORY_LOCKS: facade.DB_ADVISORY_LOCKS,
  };
}

function createIntegrationTestApp({ basePath, router, middleware = [] }) {
    const app = express();
    app.use(express.json());
    for (const handler of middleware) {
        app.use(handler);
    }

    if (basePath) {
        app.use(basePath, router);
    } else {
        app.use(router);
    }

    app.use(errorHandler);
    return app;
}

beforeAll(async () => {
    runtime = readRuntime();
    if (!runtime.runId) {
        throw new Error('Integration runtime is missing runId');
    }
    isTearingDown = false;
    suiteDatabaseName = buildSuiteDatabaseName();

    adminPool = new ReconnectingPool({
        host: runtime.host,
        port: runtime.port,
        database: runtime.adminDatabase,
        user: runtime.user,
        password: runtime.password,
    });
    attachPoolErrorHandler(adminPool, 'admin');

    log(`Creating integration suite database ${suiteDatabaseName} from template ${runtime.templateDatabase}`);

    await adminPool.query(`
        CREATE DATABASE ${quoteIdentifier(suiteDatabaseName)}
        TEMPLATE ${quoteIdentifier(runtime.templateDatabase)}
    `);

    pool = new ReconnectingPool({
        host: runtime.host,
        port: runtime.port,
        database: suiteDatabaseName,
        user: runtime.user,
        password: runtime.password,
    });
    attachPoolErrorHandler(pool, 'suite');
}, 120000);

afterAll(async () => {
    isTearingDown = true;

    let unreleased = 0;
    if (pool) {
        unreleased = await pool.endWithin(UNRELEASED_CONNECTIONS_MS);
        pool = null;
    }

    try {
        await dropSuiteDatabase();
    } finally {
        if (adminPool) {
            await adminPool.end();
            adminPool = null;
        }
        suiteDatabaseName = null;
    }
    if (unreleased > 0) {
        throw new Error(`The tests of this file did not give back ${unreleased} database connection(s)`);
    }
}, 120000);

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

export { createIntegrationDatabaseModuleMock, createIntegrationTestApp, getPool };
