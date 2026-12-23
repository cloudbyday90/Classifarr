/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { spawn } from 'node:child_process';
import { parseEmbeddedId, requireSeparatedEmbeddedAccounts } from './embeddedIdentityPolicy.mjs';
import { observeEmbeddedChild } from './embeddedChildProcess.mjs';
import { SELECTED_DATABASE_SOCKET } from './embeddedSelectedDatabaseLayout.mjs';
import { selectedApplicationConfiguration, selectedConfigurationFromEnvironment } from './selectedApplicationConfiguration.mjs';
import { EMBEDDED_SCHEMA_HANDOFF_VALUES } from '../config/embeddedSchemaHandoff.mjs';

// Held upgrade only: the application serves upgrade maintenance mode. 'rerun' when the
// supervisor has its one maintenance re-run left, 'final' after it.
const UPGRADE_HANDOFFS = Object.freeze({
  rerun: EMBEDDED_SCHEMA_HANDOFF_VALUES.held, final: EMBEDDED_SCHEMA_HANDOFF_VALUES.held_final,
});

function upgradeHandoff(upgradeMaintenance) {
  if (upgradeMaintenance === null) return {};
  if (typeof upgradeMaintenance !== 'string' || !Object.hasOwn(UPGRADE_HANDOFFS, upgradeMaintenance)) {
    throw new Error('selected_application_upgrade_invalid');
  }
  return { CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF: UPGRADE_HANDOFFS[upgradeMaintenance] };
}

export function selectedApplicationEnvironment(configuration = {}, { upgradeMaintenance = null } = {}) {
  return { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/home/classifarr', LANG: 'C.UTF-8',
    NODE_ENV: 'production', NODE_OPTIONS: '--max-old-space-size=1024',
    CLASSIFARR_RUNTIME_MODE: 'normal', CLASSIFARR_SCHEMA_MAINTENANCE: 'external',
    POSTGRES_HOST: SELECTED_DATABASE_SOCKET, POSTGRES_PORT: '5432', POSTGRES_DB: 'classifarr',
    POSTGRES_USER: 'cf_runtime', POSTGRES_POOL_MAX: '5', POSTGRES_CONNECT_RETRIES: '0',
    POSTGRES_CONN_TIMEOUT_MS: '5000', MIGRATIONS_DIR: '/app/database/migrations',
    ...selectedApplicationConfiguration(configuration), ...upgradeHandoff(upgradeMaintenance) };
}

export function assertSelectedApplicationBoundary(environment, context, accounts) {
  const { application } = requireSeparatedEmbeddedAccounts(accounts);
  // The held hint is the only optional key, and only with one of its two exact values.
  const hint = environment.CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF;
  const upgradeMaintenance = hint === undefined ? null
    : Object.entries(UPGRADE_HANDOFFS).find(([, value]) => value === hint)?.[0];
  if (upgradeMaintenance === undefined) throw new Error('selected_application_boundary_invalid');
  const expected = selectedApplicationEnvironment(selectedConfigurationFromEnvironment(environment), { upgradeMaintenance });
  if (context.platform !== 'linux' || context.cwd !== '/app' || context.uid !== application.uid
    || context.gid !== application.gid || context.args.length !== 1 || context.args[0] !== '--run'
    || Object.keys(environment).length !== Object.keys(expected).length
    || Object.entries(expected).some(([key, value]) => environment[key] !== value)) {
    throw new Error('selected_application_boundary_invalid');
  }
}

/** Trusted composition has already verified selection and provisioned app directories. */
export function startSelectedApplication({ identity, configuration = {}, upgradeMaintenance = null, spawnFn = spawn,
  uid = process.getuid?.(), platform = process.platform,
} = {}) {
  if (platform !== 'linux' || uid !== 0) throw new Error('selected_application_root_required');
  const target = `${parseEmbeddedId(identity?.uid)}:${parseEmbeddedId(identity?.gid)}`;
  const env = selectedApplicationEnvironment(configuration, { upgradeMaintenance });
  return observeEmbeddedChild(spawnFn('/sbin/su-exec', [target, '/usr/local/bin/node',
    '/app/src/scripts/runSelectedApplication.mjs', '--run'], {
    cwd: '/app', shell: false, stdio: ['ignore', 'inherit', 'inherit'], env,
  }));
}
