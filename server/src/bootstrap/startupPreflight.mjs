/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import * as db from '../config/database.mjs';
import { migrationRunner } from '../config/migrations.mjs';
import { clarificationService } from '../services/clarificationService.mjs';
import { aiEmbeddingProviderIntegrityService } from '../services/aiEmbeddingProviderIntegrityService.mjs';
import { discordConfigIntegrityService } from '../services/discordConfigIntegrityService.mjs';
import { metadataProviderIntegrityService } from '../services/metadataProviderIntegrityService.mjs';
import { policyThresholdIntegrityService } from '../services/policyThresholdIntegrityService.mjs';
import { routingConfigIntegrityService } from '../services/routingConfigIntegrityService.mjs';
import { postUpgradeService } from '../services/postUpgradeService.mjs';
import { createLogger } from '../utils/logger.mjs';
import { readSchemaMaintenanceMode } from '../config/schemaMaintenanceMode.mjs';
import { hasEmbeddedSchemaHandoff } from '../config/embeddedSchemaHandoff.mjs';
import { readHeldOutcome, SchemaMaintenanceHeldError } from '../config/upgradeMaintenanceContract.mjs';
import { hasCompletedStartupSchemaMigrations, runStartupSchemaMigrations } from './startupSchemaMigrations.mjs';

const logger = createLogger('Preflight');

async function runMigrations(migrationRunnerService) {
  // startApplication normally runs this step before importing normal services; never twice.
  if (hasCompletedStartupSchemaMigrations(migrationRunnerService)) return;
  const result = await runStartupSchemaMigrations({ migrationRunnerService });
  // Normal runtime must never start on a held schema.
  const held = readHeldOutcome(result);
  if (held) throw new SchemaMaintenanceHeldError(held);
}

async function prewarmHnswIndexes(database) {
  try {
    const prewarmResult = await database.prewarmHnswIndexes();
    if (prewarmResult.loaded) {
      logger.info(`HNSW indexes prewarmed: ${prewarmResult.blocks.text} text blocks, ${prewarmResult.blocks.image} image blocks`);
    }
  } catch (prewarmError) {
    logger.warn('HNSW prewarm skipped:', { error: prewarmError.message });
  }
}

async function checkPgStatStatements(database) {
  try {
    const pgssResult = await database.checkPgStatStatements();
    if (pgssResult.active) {
      logger.info('pg_stat_statements: active — query profiling is available');
    } else {
      logger.warn(`pg_stat_statements: inactive`, { reason: pgssResult.reason });
    }
  } catch (pgssError) {
    logger.warn('pg_stat_statements check failed:', { error: pgssError.message });
  }
}

async function runPostUpgradeTasks(postUpgradeService) {
  try {
    const taskResult = await postUpgradeService.runPendingTasks();
    logger.info('Post-upgrade task check complete', {
      executed: taskResult.executed,
      skipped: taskResult.skipped,
      failed: taskResult.failed ?? 0,
      deferred: taskResult.deferred === true,
    });
    return taskResult;
  } catch (upgradeError) {
    logger.error('Post-upgrade task error:', { error: upgradeError.message });
    // A failed preflight must not trigger a second, uncontrolled profile rebuild.
    return { deferred: true, profilesRefreshAttempted: true };
  }
}

async function auditClarificationSeedIntegrity(clarificationService) {
  try {
    await clarificationService.auditSeedIntegrity({ source: 'startup_preflight' });
  } catch (integrityError) {
    logger.warn('Clarification seed integrity audit failed:', { error: integrityError.message });
  }
}

async function auditPolicyThresholdIntegrity(policyThresholdIntegrityService) {
  try {
    await policyThresholdIntegrityService.auditPersistedThresholds({ source: 'startup_preflight' });
  } catch (integrityError) {
    logger.warn('Policy threshold integrity audit failed:', { error: integrityError.message });
  }
}

async function auditRoutingConfigIntegrity(routingConfigIntegrityService) {
  try {
    await routingConfigIntegrityService.auditPersistedMappings({ source: 'startup_preflight' });
  } catch (integrityError) {
    logger.warn('Routing config integrity audit failed:', { error: integrityError.message });
  }
}

async function auditMetadataProviderIntegrity(metadataProviderIntegrityService) {
  try {
    await metadataProviderIntegrityService.auditPersistedConfigs({ source: 'startup_preflight' });
  } catch (integrityError) {
    logger.warn('Metadata provider integrity audit failed:', { error: integrityError.message });
  }
}

async function auditAiEmbeddingProviderIntegrity(aiEmbeddingProviderIntegrityService) {
  try {
    await aiEmbeddingProviderIntegrityService.auditPersistedConfigs({ source: 'startup_preflight' });
  } catch (integrityError) {
    logger.warn('AI/embedding provider integrity audit failed:', { error: integrityError.message });
  }
}

async function auditDiscordConfigIntegrity(discordConfigIntegrityService) {
  try {
    await discordConfigIntegrityService.auditPersistedConfigs({ source: 'startup_preflight' });
  } catch (integrityError) {
    logger.warn('Discord config integrity audit failed:', { error: integrityError.message });
  }
}

async function loadRuntimeSettings(runtimeSettings) {
  runtimeSettings.ensureRuntimeSettingsFile();
  await runtimeSettings.refreshFromDatabase();
  const effectiveOmdbRuntime = runtimeSettings.getOmdbRuntimeConfig();
  logger.info('OMDb runtime configuration loaded', { config: effectiveOmdbRuntime });
}

async function recordAvxGuard(avxGuard) {
  try {
    const guardResult = await avxGuard.run();
    if (guardResult?.selected) {
      logger.info(`pgvector variant selected: ${guardResult.selected}`);
    }
  } catch (guardError) {
    logger.warn('AVX guard failed:', { error: guardError.message });
  }
}

export async function runStartupPreflight({
  environment = process.env,
  database = db,
  setLoggerDb,
  runtimeSettings,
  avxGuard,
  clarificationService: clarificationSeedService = clarificationService,
  aiEmbeddingProviderIntegrityService: aiEmbeddingProviderIntegrityAuditService = aiEmbeddingProviderIntegrityService,
  discordConfigIntegrityService: discordConfigIntegrityAuditService = discordConfigIntegrityService,
  metadataProviderIntegrityService: metadataProviderIntegrityAuditService = metadataProviderIntegrityService,
  policyThresholdIntegrityService: policyThresholdIntegrityAuditService = policyThresholdIntegrityService,
  routingConfigIntegrityService: routingConfigIntegrityAuditService = routingConfigIntegrityService,
  migrationRunnerService = migrationRunner,
  postUpgradeTaskService = postUpgradeService,
}) {
  const externalSchema = readSchemaMaintenanceMode(environment) === 'external';
  const supervisedSchema = hasEmbeddedSchemaHandoff(environment);
  await database.query('SELECT 1');
  logger.info('Database connected successfully');

  if (!externalSchema && !supervisedSchema) await runMigrations(migrationRunnerService);
  setLoggerDb(database);
  await auditClarificationSeedIntegrity(clarificationSeedService);
  await auditAiEmbeddingProviderIntegrity(aiEmbeddingProviderIntegrityAuditService);
  await auditDiscordConfigIntegrity(discordConfigIntegrityAuditService);
  await auditMetadataProviderIntegrity(metadataProviderIntegrityAuditService);
  await auditPolicyThresholdIntegrity(policyThresholdIntegrityAuditService);
  await auditRoutingConfigIntegrity(routingConfigIntegrityAuditService);
  await prewarmHnswIndexes(database);
  await checkPgStatStatements(database);
  const postUpgradeResult = await runPostUpgradeTasks(postUpgradeTaskService);
  await loadRuntimeSettings(runtimeSettings);
  await recordAvxGuard(avxGuard);
  return { postUpgradeResult };
}
