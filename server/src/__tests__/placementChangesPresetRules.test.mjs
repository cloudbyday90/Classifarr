/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import { createMockModule, createNamedMockModule } from './helpers/mockFactory.mjs';

/*
 * Counts every placement that changes with the update, and once placement from contents is turned on, for generated
 * installations whose operators use the older presets, or no rules at all. Set PLACEMENT_CHANGE_TABLE=1 to see the counts.
 */

const opened = { database: null };
const query = (...args) => opened.database.query(...args);
// Every request passes dozens of log lines, and preparing them would take longer than the decisions.
const quiet = { debug() {}, info() {}, async warn() {}, async error() {} };
jest.unstable_mockModule('../utils/logger.mjs', () => createMockModule({ createLogger: () => quiet, setLoggerDb() {} }));
jest.unstable_mockModule('../config/database.mjs', () => createNamedMockModule('pool', { query, withTransaction: callback => callback({ query }) }));

const { describePlacementChanges } = await import('./fixtures/placementChangeTests.mjs');

describePlacementChanges('presets', { onOpen: (database) => { opened.database = database; } });
