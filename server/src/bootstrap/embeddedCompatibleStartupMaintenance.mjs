/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { spawn } from 'node:child_process';
import { parseEmbeddedId } from './embeddedIdentityPolicy.mjs';
import { observeEmbeddedMaintenance } from './embeddedMaintenanceOutput.mjs';
import { compatibleMaintenanceEnvironment } from './embeddedCompatibleMaintenanceEnvironment.mjs';
import { RESTORE_VERIFICATION_REQUIRED_EXIT, RESTORE_VERIFICATION_REQUIRED_MESSAGE } from '../utils/schemaMaintenanceFailure.mjs';
import { SCHEMA_MAINTENANCE_HELD_EXIT } from '../config/upgradeMaintenanceContract.mjs';

/**
 * One pre-runtime assessment using today's identity; not privilege separation. The worker gets a
 * fixed environment and the one setting it shares with the application: where upgrade backups
 * are kept. Without it a backup taken elsewhere is never found, and every start holds again.
 */
export function startCompatibleStartupMaintenance({ spawnFn = spawn, report = () => {}, environment = process.env,
  uid = process.getuid?.(), gid = process.getgid?.(), platform = process.platform,
} = {}) {
  if (platform !== 'linux') throw new Error('compatible_startup_worker_environment_invalid');
  parseEmbeddedId(uid); parseEmbeddedId(gid);
  const child = spawnFn('/usr/local/bin/node', ['/app/src/scripts/runCompatibleStartupMaintenance.mjs', '--assess'], {
    cwd: '/app', shell: false, stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 900_000, killSignal: 'SIGKILL',
    env: { ...compatibleMaintenanceEnvironment(),
      POSTGRES_POOL_MAX: '1', POSTGRES_CONN_TIMEOUT_MS: '5000', POSTGRES_STATEMENT_TIMEOUT_MS: '5000',
      ...(environment.SCHEMA_UPGRADE_BACKUP_DIR ? { SCHEMA_UPGRADE_BACKUP_DIR: environment.SCHEMA_UPGRADE_BACKUP_DIR } : {}) },
  });
  const observed = observeEmbeddedMaintenance(child);
  return { ...observed, done: observed.done.then(result => {
    const status = result.signal === null ? { 0: 'already_active', 10: 'installed', 20: 'deferred' }[result.code] : undefined;
    try {
      if (result.signal === null && result.code === RESTORE_VERIFICATION_REQUIRED_EXIT) {
        report('restore_verification_incomplete', 'shared_identity', 'schema', RESTORE_VERIFICATION_REQUIRED_MESSAGE);
      } else if (result.signal === null && result.code === SCHEMA_MAINTENANCE_HELD_EXIT) {
        // Not a failure: the supervisor starts upgrade maintenance mode. The code passes through unchanged.
        report('held', 'shared_identity', 'schema');
      } else {
        report(status ? 'complete' : result.signal === null && result.code === 75 ? 'deferred' : 'failed', 'shared_identity', 'schema');
      }
      if (status) report(status, 'shared_identity', 'query_profiling');
    }
    catch { /* Diagnostics cannot change child completion. */ }
    return status ? { code: 0, signal: null } : result;
  }) };
}
