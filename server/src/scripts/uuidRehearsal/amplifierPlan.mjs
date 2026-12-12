/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { parseJsonPath } from '../referenceManifest/jsonPaths.mjs';
import { referenceColumns } from '../referenceManifest/manifestSchema.mjs';

/**
 * The amplifier's plan: which tables are cloned, and how every column of a clone is
 * written. Key-offset cloning adds `copy × step(group)` to a table's sequence key and to
 * every manifest-declared reference to it (foreign keys, loose references, cursors,
 * arrays, polymorphic references and declared JSON `link` and `idempotency_key` paths), so
 * the copies reference each other exactly as the originals do. Tables reached by one
 * polymorphic reference or one multi-target JSON path share a group, so the one shift is
 * right whichever target a row names. A reference to a table that is not cloned keeps
 * its value: the copy points at the original row.
 *
 * The plan fails closed. Every catalog table outside the manifest needs a hint, every hint
 * must name a real table and column, and every unique index of a cloned table must
 * contain a column whose value changes per copy (a shifted key or reference, a shifted
 * JSON member, or a hinted transform). Nothing here touches a database.
 */

export const SHIFTED_JSON_ROLES = Object.freeze(['link', 'idempotency_key']);
export const SHIFTED_JSON_ENCODINGS = Object.freeze(['number', 'decimal_text', 'number_or_text']);
const INTEGER_LIMITS = Object.freeze({
  smallint: 32_767n,
  integer: 2_147_483_647n,
  bigint: 9_223_372_036_854_775_807n,
});

function issue(code, subject, detail) {
  return Object.freeze({ code, subject, detail });
}

/** Every table the manifest mentions in any section. */
export function manifestTables(manifest) {
  return new Set([
    ...manifest.keys.map(entry => entry.table),
    ...manifest.references.map(entry => entry.table),
    ...Object.keys(manifest.nonReferenceIntegers),
    ...manifest.sharedKeys.map(entry => entry.table),
    ...manifest.compositeKeys.map(entry => entry.table),
    ...manifest.existingUuidKeys.map(entry => entry.table),
    ...manifest.jsonColumns.map(entry => entry.table),
    ...manifest.textIdColumns.map(entry => entry.table),
  ]);
}

function splitColumnRef(value) {
  const dot = value.indexOf('.');
  return { table: value.slice(0, dot), columns: value.slice(dot + 1).split('+') };
}

const targetList = target => (Array.isArray(target) ? target : [target]);

function createUnion(names) {
  const parent = new Map(names.map(name => [name, name]));
  const find = name => {
    let root = name;
    while (parent.get(root) !== root) root = parent.get(root);
    parent.set(name, root);
    return root;
  };
  const union = (left, right) => {
    const a = find(left), b = find(right);
    if (a === b) return;
    // Deterministic root: the alphabetically first member.
    if (a < b) parent.set(b, a);
    else parent.set(a, b);
  };
  return { find, union };
}

/**
 * FK topological order over every catalog table: parents before children, alphabetical
 * within a level. Self-references (a table's FK to its own key) do not order anything:
 * the amplifier shifts them with the table's own step, and loads with triggers disabled.
 */
export function topologicalOrder(tableNames, edges) {
  const names = [...tableNames].sort();
  const incoming = new Map(names.map(name => [name, new Set()]));
  const outgoing = new Map(names.map(name => [name, new Set()]));
  const selfReferences = [];
  for (const { parent, child, id } of edges) {
    if (!incoming.has(parent) || !incoming.has(child)) continue;
    if (parent === child) {
      selfReferences.push(id);
      continue;
    }
    incoming.get(child).add(parent);
    outgoing.get(parent).add(child);
  }
  const order = [];
  let ready = names.filter(name => incoming.get(name).size === 0);
  while (ready.length) {
    const next = [];
    for (const name of ready) {
      order.push(name);
      for (const child of outgoing.get(name)) {
        incoming.get(child).delete(name);
        if (incoming.get(child).size === 0) next.push(child);
      }
    }
    ready = next.sort();
  }
  const cyclic = names.filter(name => !order.includes(name));
  return { order, selfReferences: selfReferences.sort(), cyclic };
}

/**
 * Resolve the static plan from the manifest, the hints and a catalog shape.
 * Returns `{ tables, order, groups, selfReferences, issues }`; a non-empty `issues` list means
 * the amplifier must not run.
 */
export function resolveAmplifierPlan({ manifest, hints, catalog }) {
  const issues = [];
  const catalogTables = catalog.tables;
  const known = manifestTables(manifest);
  const hintFor = name => hints.tables[name];
  const amplified = name => catalogTables.has(name) && hintFor(name)?.amplify !== false;

  for (const [name, hint] of Object.entries(hints.tables)) {
    const table = catalogTables.get(name);
    if (!table) {
      // A manifest table the database does not have yet (an older schema) needs no plan; any other name is stale.
      if (!known.has(name)) issues.push(issue('hint_unknown_table', name, 'the hint names a table neither the catalog nor the manifest has'));
      continue;
    }
    for (const transform of hint.uniqueTransforms ?? []) {
      const column = table.columns.get(transform.column);
      if (!column) issues.push(issue('hint_unknown_column', `${name}.${transform.column}`, 'the transform names a column the table does not have'));
      else if (transform.key !== undefined && !['json', 'jsonb'].includes(column.type)) {
        issues.push(issue('hint_key_not_json', `${name}.${transform.column}`, 'a member transform needs a json or jsonb column'));
      }
    }
  }
  for (const name of catalogTables.keys()) {
    if (!known.has(name) && !hintFor(name)) {
      issues.push(issue('table_unclassified', name, 'the table is not in the reference manifest and has no amplifier hint'));
    }
  }

  const keyByTable = new Map(manifest.keys.map(entry => [entry.table, entry.column]));
  const union = createUnion([...catalogTables.keys()]);
  const references = new Map();
  for (const reference of manifest.references) {
    const columns = referenceColumns(reference);
    const targets = targetList(reference.target).map(splitColumnRef);
    columns.forEach((column, index) => {
      references.set(`${reference.table}.${column}`, {
        reference, targets: targets.map(target => ({ table: target.table, column: target.columns[index] ?? target.columns[0] })),
      });
    });
    if (targets.length > 1) for (const target of targets.slice(1)) union.union(targets[0].table, target.table);
  }
  const shiftedPaths = [];
  for (const entry of manifest.jsonColumns) {
    for (const path of entry.paths ?? []) {
      if (!SHIFTED_JSON_ROLES.includes(path.role) || !SHIFTED_JSON_ENCODINGS.includes(path.encoding)) continue;
      const targets = targetList(path.target).map(splitColumnRef);
      if (targets.length > 1) for (const target of targets.slice(1)) union.union(targets[0].table, target.table);
      shiftedPaths.push({ table: entry.table, column: entry.column, path, targets });
    }
  }

  const transforms = new Map();
  const memberTransforms = new Map();
  for (const [name, hint] of Object.entries(hints.tables)) {
    for (const transform of hint.uniqueTransforms ?? []) {
      if (transform.key !== undefined) {
        const key = `${name}.${transform.column}`;
        if (!memberTransforms.has(key)) memberTransforms.set(key, []);
        memberTransforms.get(key).push(transform);
      } else {
        transforms.set(`${name}.${transform.column}`, transform);
      }
    }
  }

  const ruleCache = new Map();
  const ruleFor = (table, column, depth = 0) => {
    const key = `${table}.${column}`;
    if (ruleCache.has(key)) return ruleCache.get(key);
    let rule = { kind: 'copy' };
    const reference = references.get(key);
    if (depth > 12) {
      issues.push(issue('reference_chain_too_deep', key, 'a reference chain is longer than 12 links'));
    } else if (transforms.has(key)) {
      rule = { kind: 'transform', transform: transforms.get(key) };
      if (keyByTable.get(table) === column || reference) {
        issues.push(issue('transform_conflict', key, 'a transformed column is also a key or a reference'));
      }
    } else if (keyByTable.get(table) === column) {
      rule = amplified(table) ? { kind: 'offset', group: union.find(table) } : { kind: 'copy' };
    } else if (reference) {
      const cloned = reference.targets.filter(target => amplified(target.table));
      if (cloned.length === 0) {
        rule = { kind: 'copy' };
      } else if (cloned.length !== reference.targets.length) {
        issues.push(issue('reference_targets_mixed', key, 'some targets of the reference are cloned and others are not'));
      } else if (reference.targets.length > 1) {
        const allKeys = reference.targets.every(target => keyByTable.get(target.table) === target.column);
        if (!allKeys) issues.push(issue('reference_targets_not_keys', key, 'a multi-target reference must name sequence keys'));
        rule = { kind: 'offset', group: union.find(reference.targets[0].table) };
      } else {
        const target = ruleFor(reference.targets[0].table, reference.targets[0].column, depth + 1);
        if (target.kind === 'offset') rule = { kind: reference.reference.kind === 'array' ? 'offsetArray' : 'offset', group: target.group };
        else if (target.kind === 'transform') rule = { kind: 'transform', transform: target.transform, inherited: true };
      }
    }
    ruleCache.set(key, rule);
    return rule;
  };

  const tables = new Map();
  for (const table of [...catalogTables.values()].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const hint = hintFor(table.name);
    const plan = {
      name: table.name,
      amplify: amplified(table.name),
      category: hint?.amplify === false ? hint.category : null,
      reason: hint?.amplify === false ? hint.reason : null,
      columns: [],
      jsonShifts: new Map(),
      memberTransforms: new Map(),
      identityAlways: false,
    };
    for (const column of table.columns.values()) {
      if (column.generated) {
        plan.columns.push({ name: column.name, type: column.type, elementType: column.elementType, maxLength: column.maxLength, rule: { kind: 'generated' } });
        continue;
      }
      if (column.identity === 'always') plan.identityAlways = true;
      plan.columns.push({ name: column.name, type: column.type, elementType: column.elementType, maxLength: column.maxLength,
        rule: ruleFor(table.name, column.name) });
    }
    tables.set(table.name, plan);
  }

  for (const { table, column, path, targets } of shiftedPaths) {
    const plan = tables.get(table);
    if (!plan || !catalogTables.get(table).columns.has(column)) continue;
    const cloned = targets.filter(target => amplified(target.table));
    if (cloned.length === 0) continue;
    const subject = `${table}.${column}#${path.path}`;
    if (cloned.length !== targets.length) {
      issues.push(issue('json_targets_mixed', subject, 'some targets of the JSON path are cloned and others are not'));
      continue;
    }
    if (!targets.every(target => keyByTable.get(target.table) === target.columns[0])) {
      issues.push(issue('json_target_not_key', subject, 'a shifted JSON path must name a sequence key'));
      continue;
    }
    const segments = parseJsonPath(path.path);
    if (segments.some(segment => segment.kind === 'descend')) {
      if (plan.amplify) issues.push(issue('json_path_descendant', subject, 'a shifted JSON path cannot use ..; narrow the path or keep the table at 1x'));
      continue;
    }
    if (!plan.jsonShifts.has(column)) plan.jsonShifts.set(column, []);
    plan.jsonShifts.get(column).push({ path: path.path, segments, encoding: path.encoding, group: union.find(targets[0].table) });
  }
  for (const [key, list] of memberTransforms) {
    const { table, columns } = splitColumnRef(key);
    tables.get(table)?.memberTransforms.set(columns[0], list);
  }

  for (const plan of tables.values()) {
    if (!plan.amplify) continue;
    const byName = new Map(plan.columns.map(column => [column.name, column]));
    for (const index of catalogTables.get(plan.name).uniqueIndexes) {
      const covered = index.elements.some(element => {
        if (element.expression !== undefined) return false;
        if (element.jsonKey !== undefined) {
          const shifts = plan.jsonShifts.get(element.column) ?? [];
          return shifts.some(shift => shift.segments.length === 1 && shift.segments[0].kind === 'key' && shift.segments[0].name === element.jsonKey) ||
            (plan.memberTransforms.get(element.column) ?? []).some(transform => transform.key === element.jsonKey);
        }
        return ['offset', 'offsetArray', 'transform'].includes(byName.get(element.column)?.rule.kind);
      });
      if (!covered) {
        issues.push(issue('unique_uncovered', `${plan.name}.${index.name}`,
          'no column of this unique index changes per copy; add a uniqueTransforms hint or keep the table at 1x'));
      }
    }
  }

  const edges = manifest.references.filter(reference => reference.constraint && !Array.isArray(reference.target))
    .map(reference => ({ parent: splitColumnRef(reference.target).table, child: reference.table, id: reference.id }));
  const { order, selfReferences, cyclic } = topologicalOrder(catalogTables.keys(), edges);
  for (const name of cyclic) issues.push(issue('reference_cycle', name, 'the table is part of a foreign key cycle'));

  const groups = new Map();
  for (const name of catalogTables.keys()) {
    if (!keyByTable.has(name) || !amplified(name)) continue;
    const group = union.find(name);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(name);
  }
  for (const members of groups.values()) members.sort();

  return { tables, order, groups, selfReferences, keyByTable, issues };
}

/**
 * The step of each group: the largest key any member has issued (its maximum row key or its
 * sequence position, whichever is higher) plus the hint gap. Copy `c` adds `c × step`.
 * `maxKeys` maps table name to that largest key as a BigInt (0n for an empty table).
 */
export function computeGroupSteps({ groups, maxKeys, gap }) {
  const steps = new Map();
  for (const [group, members] of groups) {
    let largest = 0n;
    for (const member of members) {
      const value = BigInt(maxKeys.get(member) ?? 0n);
      if (value > largest) largest = value;
    }
    steps.set(group, largest + BigInt(gap));
  }
  return steps;
}

/** The value copy `copy` writes for an original key `value` in a group with `step`. */
export function shiftedKey(value, copy, step) {
  return BigInt(value) + BigInt(copy) * BigInt(step);
}

/**
 * Overflow check: with values at most `step` and `k` copies, the largest written value is
 * below `k × step`. A shifted column whose integer type cannot hold that fails the plan.
 */
export function offsetOverflowIssues({ plan, steps, k }) {
  const issues = [];
  for (const table of plan.tables.values()) {
    if (!table.amplify) continue;
    for (const column of table.columns) {
      if (!['offset', 'offsetArray'].includes(column.rule.kind)) continue;
      const type = column.rule.kind === 'offsetArray' ? column.elementType : column.type;
      const limit = INTEGER_LIMITS[type];
      if (!limit) {
        issues.push(issue('offset_type_unsupported', `${table.name}.${column.name}`, `a shifted column has type ${type}`));
        continue;
      }
      const bound = BigInt(k) * (steps.get(column.rule.group) ?? 0n);
      if (bound > limit) {
        issues.push(issue('offset_overflow', `${table.name}.${column.name}`,
          `${k} copies would write values up to ${bound}, above the ${type} limit`));
      }
    }
  }
  return issues;
}
