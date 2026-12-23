/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { startSelectedApplication } from './embeddedSelectedApplication.mjs';
import { startSelectedMaintenance } from './embeddedSelectedMaintenance.mjs';
import { SELECTED_RESTORE_MAX_BYTES } from './embeddedSelectedMaintenanceContract.mjs';
import { parseEmbeddedId } from './embeddedIdentityPolicy.mjs';
import { selectedApplicationConfiguration } from './selectedApplicationConfiguration.mjs';

/** Internal reviewed-profile composition, not a public mode or saved-template override.
 * Caller holds the selection lease and owns/clears restore input after joined completion.
 */
export function selectedRuntimeComposition({ mode, identities, request = null, configuration = {}, report = () => {},
  startApplication = startSelectedApplication, startMaintenance = startSelectedMaintenance,
}) {
  if (!['normal', 'restore'].includes(mode) || (mode === 'normal' ? request !== null
    : !Buffer.isBuffer(request) || request.length === 0 || request.length > SELECTED_RESTORE_MAX_BYTES)) {
    throw new Error('selected_runtime_composition_invalid');
  }
  const database = { uid: parseEmbeddedId(identities?.database?.uid), gid: parseEmbeddedId(identities?.database?.gid) };
  const application = { uid: parseEmbeddedId(identities?.application?.uid), gid: parseEmbeddedId(identities?.application?.gid) };
  if (database.uid === application.uid || database.gid === application.gid) throw new Error('selected_runtime_identity_collision');
  const applicationConfiguration = selectedApplicationConfiguration(configuration);
  if (mode === 'restore' && Object.keys(configuration).length) throw new Error('selected_restore_configuration_refused');
  return {
    maintenanceOnly: mode === 'restore',
    startMaintenance: () => startMaintenance({ operation: mode === 'normal' ? 'schema' : 'restore',
      identity: database, request, report }),
    startApplication: mode === 'normal' ? () => startApplication({ identity: application, configuration: applicationConfiguration }) : null,
    // Held schema update: upgrade maintenance under the same application identity and settings.
    startUpgradeApplication: mode === 'normal' ? ({ rerunAvailable }) => startApplication({ identity: application,
      configuration: applicationConfiguration, upgradeMaintenance: rerunAvailable === true ? 'rerun' : 'final' }) : null,
  };
}
