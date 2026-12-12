/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { UPGRADE_HOLD_REASON_COPY, UPGRADE_HOLD_REASONS } from '../config/upgradeMaintenanceContract.mjs';
import { PRE_CONTRACT_DUMP_REASONS } from '../services/preContractDump/reasons.mjs';
import { UPGRADE_REASON_COPY as clientCopy } from '../../../client/src/utils/upgradeMaintenancePresentation.js';
import { UPGRADE_BACKUP_REASON_COPY as clientBackupCopy } from '../../../client/src/utils/upgradeBackupPresentation.js';

test('the upgrade page ships the same fixed copy for exactly the closed reason set', () => {
  expect(Object.keys(clientCopy)).toEqual([...UPGRADE_HOLD_REASONS]);
  expect(clientCopy).toEqual(UPGRADE_HOLD_REASON_COPY);
});

test('the upgrade page has fixed copy for exactly the saved backup reasons, with no command or path', () => {
  expect(Object.keys(clientBackupCopy)).toEqual([...PRE_CONTRACT_DUMP_REASONS]);
  for (const copy of Object.values(clientBackupCopy)) expect(copy).not.toMatch(/`|docker|psql|pg_dump|node |npm |\/app|CLASSIFARR_/i);
});
