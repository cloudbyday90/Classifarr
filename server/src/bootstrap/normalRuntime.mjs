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

import * as db from '../config/database.mjs';
import * as runtimeSettings from '../config/runtimeSettings.mjs';
import { discordBotService as discordBot } from '../services/discordBot.mjs';
import { providerLock } from '../services/providerLock.mjs';
import { queueService } from '../services/queueService.mjs';
import { queueStartupPerformanceReceiptService } from '../services/queueStartupPerformanceReceiptService.mjs';
import { avxGuard } from '../services/avxGuard.mjs';
import { schedulerService as defaultSchedulerService } from '../services/scheduler.mjs';
import { backfillOrchestrator } from '../services/backfillOrchestrator.mjs';
import { startSupervisorReports } from '../services/supervisorReports.mjs';
import { createApp } from './createApp.mjs';
import { initializeServices } from './initializeServices.mjs';
import { registerProcessHandlers, startHttpServer } from './runtimeLifecycle.mjs';
import { runStartupPreflight } from './startupPreflight.mjs';
import { createLogger, setLoggerDb } from '../utils/logger.mjs';

const logger = createLogger('Server');
const DEFAULT_PORT = process.env.PORT || 21324;

let server = null;

export async function startServer({
  database = db,
  discordBotService = discordBot,
  queueWorkerService = queueService,
  providerLockService = providerLock,
  runtimeSettingsService = runtimeSettings,
  avxGuardService = avxGuard,
  supervisorReports = startSupervisorReports,
  port = DEFAULT_PORT,
} = {}) {
  const app = await createApp({
    database,
    runtimeSettings: runtimeSettingsService,
    port,
  });

  await runStartupPreflight({
    database,
    setLoggerDb,
    runtimeSettings: runtimeSettingsService,
    avxGuard: avxGuardService,
  });

  // Needs the log table, and nothing waits for it.
  void supervisorReports().catch(() => {}); // swallow-error: a missing report must not end the start

  await initializeServices({
    discordBot: discordBotService,
    queueService: queueWorkerService,
    providerLock: providerLockService,
  });

  server = await startHttpServer({ app, port });
  return server;
}

export function registerServerProcessHandlers({
  processRef = process,
  queueWorkerService = queueService,
  schedulerService = defaultSchedulerService,
  backfillOrchestratorService = backfillOrchestrator,
  performanceReceiptService = queueStartupPerformanceReceiptService,
  loggerService = logger,
} = {}) {
  registerProcessHandlers({
    processRef,
    queueService: queueWorkerService,
    schedulerService,
    backfillOrchestratorService,
    performanceReceiptService,
    getServer: () => server,
    logger: loggerService,
  });
}
