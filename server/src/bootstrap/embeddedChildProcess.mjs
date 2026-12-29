/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { spawn } from 'node:child_process';
import { EMBEDDED_SCHEMA_HANDOFF_VALUES } from '../config/embeddedSchemaHandoff.mjs';
import { SUPERVISOR_NOTICE_CHANNEL_VERSION } from '../utils/supervisorNoticeProtocol.mjs';

/**
 * Observe exit immediately. A successful kill() only means a signal was sent.
 * upgradeMaintenance ('rerun' | 'final') launches the held-upgrade server: no queue or index channels.
 */
export function startEmbeddedApplication({ spawnFn = spawn, environment = process.env, queueMaintenance = false, imageIndexMaintenance = false, schemaMaintenance = false, supervisorNotices = false, upgradeMaintenance = null } = {}) {
  if (typeof queueMaintenance !== 'boolean' || typeof imageIndexMaintenance !== 'boolean'
    || typeof schemaMaintenance !== 'boolean' || typeof supervisorNotices !== 'boolean' || environment.CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF !== undefined
    || (imageIndexMaintenance && !queueMaintenance) || (supervisorNotices && !imageIndexMaintenance)
    || (upgradeMaintenance !== null && (!['rerun', 'final'].includes(upgradeMaintenance)
      || queueMaintenance || imageIndexMaintenance || schemaMaintenance))) throw new Error('embedded_application_launch_invalid');
  /** @type {import('node:child_process').StdioOptions} */
  const stdio = ['ignore', 'inherit', 'inherit'];
  if (queueMaintenance) stdio.push('pipe');
  if (imageIndexMaintenance) stdio.push('pipe');
  if (supervisorNotices) stdio.push('pipe');
  const handoff = schemaMaintenance ? EMBEDDED_SCHEMA_HANDOFF_VALUES.supervised
    : { rerun: EMBEDDED_SCHEMA_HANDOFF_VALUES.held, final: EMBEDDED_SCHEMA_HANDOFF_VALUES.held_final }[upgradeMaintenance];
  const child = spawnFn(process.execPath, ['/app/src/index.mjs'], {
    cwd: '/app', env: { ...environment,
      ...(queueMaintenance ? { CLASSIFARR_QUEUE_MAINTENANCE_CHANNEL: 'stdio-v1' } : {}),
      ...(imageIndexMaintenance ? { CLASSIFARR_IMAGE_INDEX_CHANNEL: 'stdio-v1' } : {}),
      ...(supervisorNotices ? { CLASSIFARR_SUPERVISOR_NOTICE_CHANNEL: SUPERVISOR_NOTICE_CHANNEL_VERSION } : {}),
      ...(handoff ? { CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF: handoff } : {}) },
    shell: false, stdio,
  });
  return { ...observeEmbeddedChild(child), ...(queueMaintenance ? { maintenanceChannel: child.stdio[3] } : {}),
    ...(imageIndexMaintenance ? { imageIndexChannel: child.stdio[4] } : {}),
    ...(supervisorNotices ? { noticeChannel: child.stdio.at(5) } : {}) };
}

export function observeEmbeddedChild(child) {
  let exited = false;
  let failed = false;
  const done = new Promise(resolve => {
    child.on('error', () => {
      failed = true;
      // A signal failure is not an exit. A failed spawn has no process to join.
      if (child.pid === undefined) { exited = true; resolve({ code: 1, signal: null }); }
    });
    child.once('exit', (code, signal) => {
      exited = true;
      resolve({ code: failed ? 1 : code, signal });
    });
  });
  return {
    done,
    hasExited: () => exited,
    signal: signal => {
      if (!exited) child.kill(signal);
    },
  };
}

export async function waitForEmbeddedExit(done, milliseconds) {
  let timer;
  try {
    return await Promise.race([done, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('application_exit_timeout')), milliseconds);
    })]);
  } finally { clearTimeout(timer); }
}
