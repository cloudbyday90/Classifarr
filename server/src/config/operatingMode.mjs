/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

export function readOperatingMode(environment = process.env) {
  const mode = environment.CLASSIFARR_RUNTIME_MODE ?? 'normal';
  // Upgrade maintenance mode is entered only by the application's own detection of a held upgrade.
  if (mode === 'upgrade') throw new Error('CLASSIFARR_RUNTIME_MODE must be normal or restore; upgrade maintenance starts automatically and cannot be selected');
  if (mode !== 'normal' && mode !== 'restore') throw new Error('CLASSIFARR_RUNTIME_MODE must be normal or restore');
  return mode;
}

export function getBackupRuntimeStatus() {
  const mode = readOperatingMode();
  return { mode, restoreAllowed: mode === 'restore', restartRequired: mode === 'restore' };
}
