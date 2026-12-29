/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { startEmbeddedApplication } from '../bootstrap/embeddedChildProcess.mjs';
import { createEmbeddedDatabaseControl } from '../bootstrap/embeddedDatabaseControl.mjs';
import { runEmbeddedSupervisor } from '../bootstrap/embeddedSupervisor.mjs';
import { createCompatibleQueueMaintenanceBroker } from '../bootstrap/embeddedCompatibleQueueMaintenance.mjs';
import { createCompatibleImageIndexBroker } from '../bootstrap/embeddedCompatibleImageIndex.mjs';
import { startCompatibleStartupMaintenance } from '../bootstrap/embeddedCompatibleStartupMaintenance.mjs';
import { endLifecycleProcess } from '../bootstrap/embeddedProcessEnd.mjs';
import { createSupervisorNoticeSender } from '../bootstrap/embeddedSupervisorNotices.mjs';
import { readOperatingMode } from '../config/operatingMode.mjs';
import { leaveStopNote } from '../utils/supervisorStopNote.mjs';

export function assertEmbeddedSupervisorEnvironment(environment, { uid, platform, cwd, args }) {
  if (platform !== 'linux' || !Number.isInteger(uid) || uid <= 0 || cwd !== '/app'
    || args.length !== 1 || args[0] !== '--run'
    || environment.CLASSIFARR_QUEUE_MAINTENANCE_CHANNEL !== undefined
    || environment.CLASSIFARR_IMAGE_INDEX_CHANNEL !== undefined
    || environment.CLASSIFARR_SUPERVISOR_NOTICE_CHANNEL !== undefined
    || environment.CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF !== undefined
    || (environment.CLASSIFARR_SCHEMA_MAINTENANCE ?? 'startup') !== 'startup'
    || environment.POSTGRES_HOST !== 'localhost' || environment.POSTGRES_PORT !== '5432'
    || environment.POSTGRES_DB !== 'classifarr' || environment.POSTGRES_USER !== 'classifarr') {
    throw new Error('embedded_supervisor_environment_invalid');
  }
}

export function embeddedRuntimeComposition({ environment = process.env, start = startEmbeddedApplication,
  attach = createCompatibleQueueMaintenanceBroker, attachIndexes = createCompatibleImageIndexBroker, report = () => {},
  startMaintenance = startCompatibleStartupMaintenance, openNotices = createSupervisorNoticeSender, leaveNote = leaveStopNote,
} = {}) {
  const normal = readOperatingMode(environment) === 'normal';
  return {
    ...(normal ? { startMaintenance: () => startMaintenance({ report }), maintenanceTimeoutMs: 920_000 } : {}),
    ...(normal ? { openNotices: application => openNotices(application.noticeChannel), leaveStopNote: reason => leaveNote(reason) } : {}),
    startApplication: () => start({ environment, queueMaintenance: normal, imageIndexMaintenance: normal, schemaMaintenance: normal,
      supervisorNotices: normal }),
    // Held upgrade: no queue or index channels; the child serves upgrade maintenance mode only.
    ...(normal ? { startUpgradeApplication: ({ rerunAvailable }) => start({ environment,
      upgradeMaintenance: rerunAvailable === true ? 'rerun' : 'final' }) } : {}),
    ...(normal ? { attachRuntimeMaintenance: (application, onFatal) => {
      const brokers = [];
      try {
        brokers.push(attach({ channel: application.maintenanceChannel,
          report: status => report(status, 'shared_identity', 'queue_recovery') }));
        brokers.push(attachIndexes({ channel: application.imageIndexChannel,
          report: status => report(status, 'shared_identity', 'image_indexes') }));
        report('available', 'shared_identity', 'queue_recovery');
        report('available', 'shared_identity', 'image_indexes');
      } catch { onFatal(); }
      return { async stop() {
        const results = await Promise.allSettled(brokers.map(broker => Promise.resolve().then(() => broker.stop())));
        if (results.some(result => result.status === 'rejected')) throw new Error('maintenance_exit_unconfirmed');
      } };
    } } : {}),
  };
}

if (import.meta.main) {
  let code = 1;
  try {
    assertEmbeddedSupervisorEnvironment(process.env, {
      uid: process.getuid?.(), platform: process.platform, cwd: process.cwd(), args: process.argv.slice(2),
    });
    code = await runEmbeddedSupervisor({
      database: createEmbeddedDatabaseControl(),
      ...embeddedRuntimeComposition({ report: (status, authority, operation, message) =>
        process.stdout.write(`${JSON.stringify({ component: 'EmbeddedQueueMaintenance', status, authority, operation,
          ...(message ? { message } : {}) })}\n`) }),
      report: (status, reason, diagnostics) => process.stdout.write(`${JSON.stringify({ component: 'EmbeddedSupervisor', status,
        ...(reason ? { reason } : {}), ...(diagnostics ? { diagnostics } : {}) })}\n`),
    });
  } catch {
    process.stderr.write('Embedded supervisor refused startup; verify the packaged embedded entrypoint and configuration.\n');
  }
  await endLifecycleProcess(code);
}
