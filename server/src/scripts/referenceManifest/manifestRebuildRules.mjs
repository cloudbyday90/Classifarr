/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/**
 * Eligibility for the `rebuild` strategy. A key marked `"strategy": "rebuild"` is converted by a
 * gated `rebuild` migration: its table is emptied and the key column becomes a UUIDv7 key in
 * place, in one release, with no `legacy_id`. That is safe only when nothing kept points at the
 * table's rows, so the marker is refused on a table that:
 *
 * - is the target of any manifest reference (fk, shared_pk, loose, loose_pk, polymorphic, array
 *   or cursor), a declared gateway reference, a stored cursor, an internal text ID column or a
 *   declared JSON path of any role;
 * - has its IDs carried by an external surface (`carries`); a surface value merely stored in the
 *   table (`storedIn`) is outbound and is refused only as immutable evidence;
 * - holds immutable evidence (an immutable text ID column or JSON path);
 * - has exposure A (durable outside the database), B (in configuration archives) or E
 *   (protected by tooling), whose old IDs must keep resolving.
 *
 * A rebuilt key drops the legacy value (`legacy: "drop"`) and moves from `legacy` straight to
 * `contracted`, so `expanded`, `reconciled` and `retained` are refused with the marker.
 */

export const REBUILD_STRATEGY = 'rebuild';
export const REBUILD_REFUSED_EXPOSURES = Object.freeze({
  A: 'durable outside the database',
  B: 'kept in configuration archives',
  E: 'protected by tooling',
});
const REBUILD_STATES = new Set(['legacy', 'contracted']);

const tableOf = columnRef => String(columnRef).split('.')[0];
const targetsTable = (target, table) => (Array.isArray(target) ? target : [target]).some(entry => tableOf(entry) === table);

/** Every reason `table` cannot be rebuilt, from the manifest's own entries; empty means eligible. */
export function rebuildBlockers(manifest, table) {
  const blockers = [];
  for (const reference of manifest.references ?? []) {
    if (targetsTable(reference.target, table)) blockers.push(`reference ${reference.id} (${reference.kind}) points at it`);
  }
  for (const reference of manifest.gateway?.references ?? []) {
    if (targetsTable(reference.target, table)) blockers.push(`gateway reference ${reference.id} points at it`);
  }
  for (const cursor of manifest.cursors ?? []) {
    if (targetsTable(cursor.target, table)) blockers.push(`cursor ${cursor.id} points at it`);
  }
  for (const column of manifest.textIdColumns ?? []) {
    if (column.target !== undefined && targetsTable(column.target, table)) blockers.push(`text ID column ${column.table}.${column.column} points at it`);
    if (column.table === table && column.immutable === true) blockers.push(`text ID column ${column.table}.${column.column} is immutable evidence`);
  }
  for (const entry of manifest.jsonColumns ?? []) {
    for (const path of entry.paths ?? []) {
      if (targetsTable(path.target, table)) blockers.push(`JSON path ${entry.table}.${entry.column}#${path.path} (${path.role}) points at it`);
      if (entry.table === table && path.immutable === true) blockers.push(`JSON path ${entry.table}.${entry.column}#${path.path} is immutable evidence`);
    }
  }
  // `carries` names the keys a surface puts outside the database. `storedIn` only names where a copy
  // of the surface value is kept: an outbound value, refused above when it is immutable evidence.
  for (const surface of manifest.externalSurfaces ?? []) {
    if ((surface.carries ?? []).some(ref => tableOf(ref) === table)) blockers.push(`external surface ${surface.id} carries its IDs`);
  }
  return blockers;
}

/** Issues for every key that carries the rebuild marker; an empty list means each one is eligible. */
export function rebuildRuleIssues(manifest) {
  const issues = [];
  for (const key of manifest.keys ?? []) {
    if (key.strategy !== REBUILD_STRATEGY) continue;
    const add = message => issues.push(`${key.table}.${key.column}: strategy rebuild ${message}`);
    if (Object.hasOwn(REBUILD_REFUSED_EXPOSURES, key.exposure)) {
      add(`is refused for exposure ${key.exposure} (${REBUILD_REFUSED_EXPOSURES[key.exposure]}): old IDs must keep resolving`);
    }
    if (key.legacy !== 'drop') add('drops the legacy value; legacy must be drop');
    if (!REBUILD_STATES.has(key.state)) add(`moves from legacy straight to contracted; state ${key.state} is refused`);
    for (const blocker of rebuildBlockers(manifest, key.table)) add(`is refused: ${blocker}`);
  }
  return issues;
}
