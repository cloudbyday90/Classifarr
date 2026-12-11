/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { UPGRADE_HOLD_REASON_COPY, UPGRADE_HOLD_REASONS } from '../config/upgradeMaintenanceContract.mjs';
import { UPGRADE_REASON_COPY as clientCopy } from '../../../client/src/utils/upgradeMaintenancePresentation.js';

test('the upgrade page ships the same fixed copy for exactly the closed reason set', () => {
  expect(Object.keys(clientCopy)).toEqual([...UPGRADE_HOLD_REASONS]);
  expect(clientCopy).toEqual(UPGRADE_HOLD_REASON_COPY);
});
