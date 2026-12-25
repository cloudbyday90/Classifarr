/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: licensed under GPL-3.0
 * See LICENSE file for details.
 */

import { setImmediate as setImmediatePromise } from 'node:timers/promises';
import { afterEach, jest } from '@jest/globals';

import { createLoggerModuleMock } from './helpers/mockFactory.mjs';
const idleBackfillService = {
    setManualBackfillService: jest.fn(),
    startIdleBackfill: jest.fn().mockResolvedValue(),
    stopIdleBackfill: jest.fn(),
    getStatus: jest.fn().mockReturnValue({ isRunning: false })
};

const scheduledBackfillService = {
    initScheduler: jest.fn().mockResolvedValue(),
    stop: jest.fn(),
    getSchedule: jest.fn().mockReturnValue({ enabled: true })
};

const manualBackfillService = {
    getStatus: jest.fn()
};

const embeddingTextRebuildService = {
    run: jest.fn(),
    stop: jest.fn()
};

const classificationSearchTextRefreshService = {
    run: jest.fn(),
    stop: jest.fn()
};

const idleDetector = {
    start: jest.fn(),
    stop: jest.fn(),
    on: jest.fn(),
    removeListener: jest.fn(),
    isIdle: jest.fn().mockReturnValue(false),
    getState: jest.fn().mockReturnValue({
        isIdle: false,
        timeSinceActivity: 0,
        threshold: 30000,
    }),
};

await jest.unstable_mockModule('../services/idleBackfillService.mjs', () => ({ idleBackfillService }));

await jest.unstable_mockModule('../services/scheduledBackfillService.mjs', () => ({ scheduledBackfillService }));

await jest.unstable_mockModule('../services/manualBackfillService.mjs', () => ({ manualBackfillService }));

await jest.unstable_mockModule('../services/embeddingTextRebuildService.mjs', () => ({ embeddingTextRebuildService }));

await jest.unstable_mockModule('../services/classificationSearchTextRefreshService.mjs', () => ({ classificationSearchTextRefreshService }));

await jest.unstable_mockModule('../utils/idleDetector.mjs', () => ({
        idleDetector
}));

await jest.unstable_mockModule('../utils/logger.mjs', () => createLoggerModuleMock().module);

const { backfillOrchestrator } = await import('../services/backfillOrchestrator.mjs');

describe('BackfillOrchestrator', () => {
    beforeEach(() => {
        idleBackfillService.setManualBackfillService.mockReset();
        idleBackfillService.startIdleBackfill.mockReset();
        idleBackfillService.stopIdleBackfill.mockReset();
        idleBackfillService.getStatus.mockReset();
        scheduledBackfillService.initScheduler.mockReset();
        scheduledBackfillService.stop.mockReset();
        scheduledBackfillService.getSchedule.mockReset();
        manualBackfillService.getStatus.mockReset();
        embeddingTextRebuildService.run.mockReset().mockResolvedValue({ status: 'completed' });
        embeddingTextRebuildService.stop.mockReset();
        classificationSearchTextRefreshService.run.mockReset().mockResolvedValue({ status: 'completed' });
        classificationSearchTextRefreshService.stop.mockReset();
        idleDetector.start.mockReset();
        idleDetector.stop.mockReset();
        idleDetector.on.mockReset();
        idleDetector.removeListener.mockReset();
        idleDetector.isIdle.mockReset();
        idleDetector.getState.mockReset();
        backfillOrchestrator.initialized = false;
        backfillOrchestrator.stopped = false;
        backfillOrchestrator.idleListener = null;
        backfillOrchestrator.activeListener = null;
        backfillOrchestrator.recoveryTimer = null;
        idleBackfillService.startIdleBackfill.mockResolvedValue();
        idleBackfillService.getStatus.mockReturnValue({ isRunning: false });
        scheduledBackfillService.initScheduler.mockResolvedValue();
        scheduledBackfillService.getSchedule.mockReturnValue({ enabled: true });
        idleDetector.isIdle.mockReturnValue(false);
        idleDetector.getState.mockReturnValue({
            isIdle: false,
            timeSinceActivity: 0,
            threshold: 30000,
        });
    });

    afterEach(() => {
        backfillOrchestrator.shutdown();
    });

    it('does not start idle backfill while manual backfill is running', async () => {
        manualBackfillService.getStatus.mockResolvedValue({ status: 'running' });

        await backfillOrchestrator.init();

        const idleHandler = idleDetector.on.mock.calls.find(([event]) => event === 'idle')[1];
        await idleHandler();

        expect(idleBackfillService.startIdleBackfill).not.toHaveBeenCalled();
    });

    it('starts idle backfill when manual backfill is not active', async () => {
        manualBackfillService.getStatus.mockResolvedValue({ status: 'idle' });

        await backfillOrchestrator.init();

        const idleHandler = idleDetector.on.mock.calls.find(([event]) => event === 'idle')[1];
        await idleHandler();

        expect(idleBackfillService.startIdleBackfill).toHaveBeenCalled();
        expect(scheduledBackfillService.initScheduler).toHaveBeenCalled();
    });

    it('starts idle backfill during init when the system is already idle and manual backfill is inactive', async () => {
        manualBackfillService.getStatus.mockResolvedValue({ status: 'idle' });
        idleDetector.getState.mockReturnValue({
            isIdle: false,
            timeSinceActivity: 30005,
            threshold: 30000,
        });

        await backfillOrchestrator.init();

        expect(idleBackfillService.startIdleBackfill).toHaveBeenCalledTimes(1);
        expect(idleDetector.start).toHaveBeenCalled();
    });

    it('does not start idle backfill during init when manual backfill is already running', async () => {
        manualBackfillService.getStatus.mockResolvedValue({ status: 'running' });
        idleDetector.getState.mockReturnValue({
            isIdle: false,
            timeSinceActivity: 30005,
            threshold: 30000,
        });

        await backfillOrchestrator.init();

        expect(idleBackfillService.startIdleBackfill).not.toHaveBeenCalled();
    });

    it('updates older embeddings only after titles without any embedding were handled', async () => {
        manualBackfillService.getStatus.mockResolvedValue({ status: 'idle' });
        let finishIdleBackfill;
        idleBackfillService.startIdleBackfill.mockReturnValue(new Promise(resolve => { finishIdleBackfill = resolve; }));

        const idleWork = backfillOrchestrator.runIdleWork('test');
        await setImmediatePromise();
        expect(classificationSearchTextRefreshService.run).toHaveBeenCalledTimes(1);
        expect(embeddingTextRebuildService.run).not.toHaveBeenCalled();

        finishIdleBackfill();
        await idleWork;
        expect(embeddingTextRebuildService.run).toHaveBeenCalledTimes(1);
    });

    it('continues with older embeddings when the idle backfill fails', async () => {
        manualBackfillService.getStatus.mockResolvedValue({ status: 'idle' });
        idleBackfillService.startIdleBackfill.mockRejectedValue(new Error('backfill failed'));

        await backfillOrchestrator.init();
        await idleDetector.on.mock.calls.find(([event]) => event === 'idle')[1]();
        await setImmediatePromise();

        expect(embeddingTextRebuildService.run).toHaveBeenCalledTimes(1);
    });

    it('stops the update when the app becomes active and at shutdown', async () => {
        await backfillOrchestrator.init();
        idleDetector.on.mock.calls.find(([event]) => event === 'active')[1]();
        expect(embeddingTextRebuildService.stop).toHaveBeenCalledTimes(1);
        expect(classificationSearchTextRefreshService.stop).toHaveBeenCalledTimes(1);

        backfillOrchestrator.shutdown();
        expect(embeddingTextRebuildService.stop).toHaveBeenCalledTimes(2);
        expect(classificationSearchTextRefreshService.stop).toHaveBeenCalledTimes(2);
    });

    it('starts no further work when shutdown arrives while the idle backfill is finishing', async () => {
        manualBackfillService.getStatus.mockResolvedValue({ status: 'idle' });
        let finishIdleBackfill;
        idleBackfillService.startIdleBackfill.mockReturnValue(new Promise(resolve => { finishIdleBackfill = resolve; }));
        await backfillOrchestrator.init();
        const idleHandler = idleDetector.on.mock.calls.find(([event]) => event === 'idle')[1];

        const idleWork = idleHandler();
        await setImmediatePromise();
        expect(idleBackfillService.startIdleBackfill).toHaveBeenCalledTimes(1);
        backfillOrchestrator.shutdown();
        finishIdleBackfill();
        await idleWork;

        // Neither a late event nor a settings change starts anything afterwards.
        await idleHandler();
        await backfillOrchestrator.maybeStartIdleBackfill('late');
        expect(embeddingTextRebuildService.run).not.toHaveBeenCalled();
        expect(classificationSearchTextRefreshService.run).toHaveBeenCalledTimes(1);
        expect(idleBackfillService.startIdleBackfill).toHaveBeenCalledTimes(1);
    });

    it('starts no idle backfill when shutdown arrives while the keyword text is refreshed', async () => {
        manualBackfillService.getStatus.mockResolvedValue({ status: 'idle' });
        let finishRefresh;
        classificationSearchTextRefreshService.run.mockReturnValue(new Promise(resolve => { finishRefresh = resolve; }));

        const idleWork = backfillOrchestrator.runIdleWork('test');
        backfillOrchestrator.shutdown();
        finishRefresh();
        await idleWork;

        expect(idleBackfillService.startIdleBackfill).not.toHaveBeenCalled();
        expect(embeddingTextRebuildService.run).not.toHaveBeenCalled();
    });

    it('does not start its timer when shutdown arrives during initialization', async () => {
        let finishScheduler;
        scheduledBackfillService.initScheduler.mockReturnValue(new Promise(resolve => { finishScheduler = resolve; }));

        const initialization = backfillOrchestrator.init();
        backfillOrchestrator.shutdown();
        finishScheduler();
        await initialization;

        expect(backfillOrchestrator.initialized).toBe(false);
        expect(backfillOrchestrator.recoveryTimer).toBeNull();
        expect(scheduledBackfillService.stop).toHaveBeenCalledTimes(2);
    });

    it('works again after it is initialized again', async () => {
        manualBackfillService.getStatus.mockResolvedValue({ status: 'idle' });
        backfillOrchestrator.shutdown();
        await backfillOrchestrator.init();
        await backfillOrchestrator.runIdleWork('test');
        expect(embeddingTextRebuildService.run).toHaveBeenCalledTimes(1);
    });
});
