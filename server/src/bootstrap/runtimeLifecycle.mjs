/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import os from 'node:os';
import v8 from 'node:v8';
import { createLogger } from '../utils/logger.mjs';

const logger = createLogger('Lifecycle');

function defaultExit(code) {
  // eslint-disable-next-line n/no-process-exit -- injectable exit handler for graceful shutdown (mocked in tests)
  process.exit(code);
}

function defaultSetTimeout(callback, delayMs) {
  return setTimeout(callback, delayMs);
}

function logStartupBanner(port) {
  logger.info(`Classifarr server running on port ${port}`);
  logger.info(`API Documentation: http://localhost:${port}/api/docs`);
  logger.info(`Health Check: http://localhost:${port}/health`);

  const hasExplicitCap = (process.env.NODE_OPTIONS || '').includes('max-old-space-size');
  if (hasExplicitCap) {
    return;
  }

  const heapLimitMb = Math.round(v8.getHeapStatistics().heap_size_limit / 1024 / 1024);
  const freeMemMb = Math.round(os.freemem() / 1024 / 1024);
  const totalMemMb = Math.round(os.totalmem() / 1024 / 1024);
  // eslint-disable-next-line no-console -- intentional startup warning before logger is initialized
  console.warn(
    `[WARN] --max-old-space-size not set. Node.js heap auto-capped at ~${heapLimitMb} MB. ` +
    `Free RAM: ${freeMemMb} MB / ${totalMemMb} MB. ` +
    `On low-memory hosts this can cause OOM crashes. ` +
    `Set memory limits in docker-compose or pass NODE_OPTIONS=--max-old-space-size=<MB>.`
  );
}

export async function startHttpServer({ app, port, host = '0.0.0.0' }) {
  return new Promise((resolve) => {
    const server = app.listen(port, host, () => {
      logStartupBanner(port);
      queueMicrotask(() => resolve(server));
    });
  });
}

export async function gracefulShutdown({
  signal,
  queueService,
  schedulerService,
  backfillOrchestratorService,
  performanceReceiptService,
  server,
  exit = defaultExit,
  setTimeoutFn = defaultSetTimeout,
  clearTimeoutFn = clearTimeout,
  exitCode = 0,
}) {
  logger.info(`Received ${signal}, starting graceful shutdown`);

  const forceExit = setTimeoutFn(() => {
    logger.error('Graceful shutdown timed out after 10 s, forcing exit');
    exit(1);
  }, 10_000);
  forceExit.unref?.();

  // Best-effort telemetry must neither start new writes nor delay shutdown.
  performanceReceiptService?.stop();

  try {
    schedulerService?.resetState?.();
  } catch (error) {
    logger.error('Scheduler graceful shutdown error:', { error: error.message });
  }

  try {
    backfillOrchestratorService?.shutdown();
  } catch (error) {
    logger.error('Background data update graceful shutdown error:', { error: error.message });
  }

  // Stop new HTTP admission now, while queue claims are released. Do not spend
  // the host's stop window accepting more work or serializing independent drains.
  const httpClosed = server ? new Promise((resolve) => {
    server.close(() => {
      logger.info('HTTP server closed');
      resolve();
    });
  }) : Promise.resolve();

  try {
    await queueService.gracefulShutdown();
  } catch (error) {
    logger.error('Queue graceful shutdown error:', { error: error.message });
  }

  await httpClosed;

  clearTimeoutFn(forceExit);
  exit(exitCode);
}

let registeredShutdown = null;

/**
 * Ends the normal runtime through the same graceful shutdown as SIGTERM, with `exitCode`.
 * Used once an administrator confirmed restarting into upgrade maintenance for a backup
 * restore (UPGRADE_RESTORE_RESTART_EXIT). False when no process handlers are registered.
 */
export function requestRegisteredShutdown(reason, exitCode) {
  if (!registeredShutdown) return false;
  registeredShutdown(reason, exitCode);
  return true;
}

export const canRequestRegisteredShutdown = () => registeredShutdown !== null;

export function normalizeUnhandledReason(reason) {
  if (reason instanceof Error) {
    return {
      name: reason.name,
      message: reason.message,
    };
  }

  if (typeof reason === 'string') {
    return { message: reason };
  }

  return { reason };
}

export function registerProcessHandlers({
  processRef = process,
  queueService,
  schedulerService,
  backfillOrchestratorService,
  performanceReceiptService,
  getServer,
  logger,
  exit = defaultExit,
  setTimeoutFn = defaultSetTimeout,
  clearTimeoutFn = clearTimeout,
}) {
  let shutdownPromise;
  const requestShutdown = (signal, exitCode = 0) => shutdownPromise ??= gracefulShutdown({
    signal,
    queueService,
    schedulerService,
    backfillOrchestratorService,
    performanceReceiptService,
    server: getServer(),
    exit,
    setTimeoutFn,
    clearTimeoutFn,
    exitCode,
  });
  registeredShutdown = requestShutdown;
  processRef.on('SIGTERM', () => requestShutdown('SIGTERM'));
  processRef.on('SIGINT', () => requestShutdown('SIGINT'));

  processRef.on('unhandledRejection', (reason, promise) => {
    const payload = {
      ...normalizeUnhandledReason(reason),
      promiseType: typeof promise,
    };
    const options = reason instanceof Error ? { error: reason } : {};
    logger.error('Unhandled promise rejection', payload, options);
  });

  processRef.on('uncaughtException', (error) => {
    const forceExit = setTimeoutFn(() => {
      exit(1);
    }, 5000);
    forceExit.unref?.();

    logger.error(
      'Uncaught exception encountered; exiting process',
      { error: error.message, name: error.name },
      { error }
    ).finally(() => {
      clearTimeoutFn(forceExit);
      exit(1);
    });
  });
}
