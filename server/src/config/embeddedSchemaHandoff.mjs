/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { readOperatingMode } from './operatingMode.mjs';
import { readSchemaMaintenanceMode } from './schemaMaintenanceMode.mjs';

// supervised: maintenance completed. held: maintenance held the upgrade and one re-run
// remains for this supervisor start. held_final: held again after that re-run.
const HANDOFFS = Object.freeze({
  'supervised-v1': 'supervised',
  'supervised-held-v1': 'held',
  'supervised-held-final-v1': 'held_final',
});
export const EMBEDDED_SCHEMA_HANDOFF_VALUES = Object.freeze({
  supervised: 'supervised-v1', held: 'supervised-held-v1', held_final: 'supervised-held-final-v1',
});

/**
 * Routing hint only: callers must independently verify the database ledger or the hold.
 * The held hints also admit external schema mode: the selected deployment's maintenance
 * child holds the upgrade, and its application never migrates in process.
 */
export function readEmbeddedSchemaHandoff(environment = process.env) {
  const value = environment.CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF;
  if (value === undefined) return null;
  const handoff = typeof value === 'string' && Object.hasOwn(HANDOFFS, value) ? HANDOFFS[value] : null;
  if (!handoff || readOperatingMode(environment) !== 'normal') throw new Error('embedded_schema_handoff_invalid');
  const schema = readSchemaMaintenanceMode(environment);
  if (handoff === 'supervised' && schema !== 'startup') throw new Error('embedded_schema_handoff_invalid');
  return handoff;
}

/** Any supervised handoff means the maintenance child owns schema changes; never migrate in process. */
export function hasEmbeddedSchemaHandoff(environment = process.env) {
  return readEmbeddedSchemaHandoff(environment) !== null;
}
