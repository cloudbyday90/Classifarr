/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { getUpgradeReadinessService } from './schemaUpgradeReadiness/service.mjs';

export const UPGRADE_READINESS_CHECK_TASK = 'upgrade-readiness-check';
export const UPGRADE_BACKUP_REHEARSAL_TASK = 'upgrade-backup-rehearsal';
/** Every six hours, and first five minutes after start; noOverlap and scheduler admission apply. */
export const UPGRADE_READINESS_CRON = '0 */6 * * *';
export const UPGRADE_READINESS_INITIAL_DELAY_MS = 5 * 60 * 1000;

/**
 * Normal runtime: the upgrade readiness checks on a schedule, and the administrator's backup
 * rehearsal as a scheduler task, so both pass the scheduler's admission. The rehearsal never
 * runs on a schedule. `scheduler.resetState()` stops a running rehearsal.
 */
export function registerUpgradeReadinessSchedule(scheduler, { service = getUpgradeReadinessService() } = {}) {
  if (scheduler.upgradeReadinessService !== service) scheduler.upgradeReadinessService?.stop();
  scheduler.upgradeReadinessService = service;
  service.attachRunner(task => scheduler.runScheduledTask(UPGRADE_BACKUP_REHEARSAL_TASK, task));
  const check = async () => { await service.runChecks(); };
  scheduler.schedule(UPGRADE_READINESS_CHECK_TASK, UPGRADE_READINESS_CRON, check, null, { noOverlap: true });
  scheduler.scheduleInitial(UPGRADE_READINESS_CHECK_TASK, UPGRADE_READINESS_INITIAL_DELAY_MS, check);
}
