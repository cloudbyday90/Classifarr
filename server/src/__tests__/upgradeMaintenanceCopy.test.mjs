/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { UPGRADE_HOLD_REASON_COPY, UPGRADE_HOLD_REASONS } from '../config/upgradeMaintenanceContract.mjs';
import { PRE_CONTRACT_DUMP_REASONS } from '../services/preContractDump/reasons.mjs';
import { UPGRADE_REASON_COPY as clientCopy } from '../../../client/src/utils/upgradeMaintenancePresentation.js';
import { UPGRADE_BACKUP_REASON_COPY as clientBackupCopy } from '../../../client/src/utils/upgradeBackupPresentation.js';
import { UPGRADE_APPLY_CHECK_COPY as clientCheckCopy, UPGRADE_APPLY_FAILURE_COPY as clientFailureCopy }
  from '../../../client/src/utils/upgradeApplyPresentation.js';
import { CONTRACT_FAILURE_KINDS } from '../services/contractGateRecord.mjs';
import { CONTRACT_PRECONDITION_CHECKS } from '../config/migrationClass.mjs';
import { RESTORE_RUN_REASONS, RESTORE_UNAVAILABLE_REASONS, RESTORE_UNUSABLE_REASONS } from '../services/preContractRestore/reasons.mjs';
import { UPGRADE_RESTORE_REASON_COPY as clientRestoreCopy } from '../../../client/src/utils/upgradeRestorePresentation.js';

test('the upgrade page ships the same fixed copy for exactly the closed reason set', () => {
  expect(Object.keys(clientCopy)).toEqual([...UPGRADE_HOLD_REASONS]);
  expect(clientCopy).toEqual(UPGRADE_HOLD_REASON_COPY);
});

test('the upgrade page has fixed copy for exactly the saved backup reasons, with no command or path', () => {
  expect(Object.keys(clientBackupCopy)).toEqual([...PRE_CONTRACT_DUMP_REASONS]);
  for (const copy of Object.values(clientBackupCopy)) expect(copy).not.toMatch(/`|docker|psql|pg_dump|node |npm |\/app|CLASSIFARR_/i);
});

test('the upgrade page has fixed copy for exactly the saved apply failure kinds and precondition checks', () => {
  expect(Object.keys(clientFailureCopy)).toEqual([...CONTRACT_FAILURE_KINDS]);
  expect(Object.keys(clientCheckCopy)).toEqual([...CONTRACT_PRECONDITION_CHECKS]);
  for (const copy of [...Object.values(clientFailureCopy), ...Object.values(clientCheckCopy)]) {
    expect(copy).not.toMatch(/`|docker|psql|pg_dump|node |npm |\/app|CLASSIFARR_/i);
  }
});
test('the restore section has fixed copy for exactly the saved restore reasons, with no command, path or tool name', () => {
  expect(Object.keys(clientRestoreCopy)).toEqual([...RESTORE_UNAVAILABLE_REASONS, ...RESTORE_UNUSABLE_REASONS, ...RESTORE_RUN_REASONS]);
  for (const copy of Object.values(clientRestoreCopy)) expect(copy).not.toMatch(/`|docker|psql|pg_dump|pg_restore|node |npm |\/app|CLASSIFARR_/i);
});