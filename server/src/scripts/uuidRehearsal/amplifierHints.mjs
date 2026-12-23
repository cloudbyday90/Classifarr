/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
/* eslint-disable security/detect-non-literal-fs-filename -- The hints path is the fixed checked-in file or a test-supplied path; nothing comes from request input. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

/**
 * Per-table hints for the rehearsal amplifier (`database/schema/reference-amplifier.json`).
 * The reference manifest says which columns hold keys and references; these hints only say
 * what key-offset cloning cannot infer:
 *
 * - `amplify: false` keeps a table at its restored size, with a closed `category` and a reason
 *   (singletons, slot and bucket tables, configuration, upgrade bookkeeping, rows keyed by an
 *   external identifier, and evidence whose stored text is checked against the row);
 * - `uniqueTransforms` rewrite a natural unique value per copy so the copies do not collide:
 *   `suffix` appends `_c<copy>` (within the column's length), `hex` and `token` replace the
 *   value with a digest of (value, copy) in the column's own format, `uuid` derives a UUID
 *   from (value, copy). References to a transformed column follow the same transform.
 */

export const REFERENCE_AMPLIFIER_CONTRACT = 'classifarr.reference-amplifier.v1';
export const DEFAULT_REFERENCE_AMPLIFIER_PATH = resolve(import.meta.dirname, '../../../../database/schema/reference-amplifier.json');
export const AMPLIFIER_SKIP_CATEGORIES = Object.freeze([
  'singleton', 'slot', 'configuration', 'upgrade_bookkeeping', 'external_key', 'constraint_bound_evidence',
]);
export const UNIQUE_TRANSFORM_KINDS = Object.freeze(['suffix', 'hex', 'token', 'uuid']);

const identifier = z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/);
const reason = z.string().min(20).max(400);

const transformSchema = z.strictObject({
  column: identifier,
  kind: z.enum(UNIQUE_TRANSFORM_KINDS),
  key: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/).optional(),
  prefix: z.string().regex(/^[A-Za-z0-9_:.-]{1,60}$/).optional(),
  length: z.number().int().min(8).max(64).optional(),
});

const skipSchema = z.strictObject({
  amplify: z.literal(false),
  category: z.enum(AMPLIFIER_SKIP_CATEGORIES),
  reason,
});

const transformHintSchema = z.strictObject({
  uniqueTransforms: z.array(transformSchema).min(1).max(8),
  note: reason.optional(),
});

export const referenceAmplifierSchema = z.strictObject({
  contract: z.literal(REFERENCE_AMPLIFIER_CONTRACT),
  gap: z.number().int().min(1).max(1_000_000),
  tables: z.record(identifier, z.union([skipSchema, transformHintSchema])),
});

function transformIssues(table, transform) {
  const subject = `${table}.${transform.column}${transform.key ? `#${transform.key}` : ''}`;
  const issues = [];
  if (transform.key !== undefined && transform.kind !== 'suffix') issues.push(`${subject}: a JSON member transform must be kind suffix`);
  if (transform.kind === 'token' && (transform.prefix === undefined || transform.length === undefined)) {
    issues.push(`${subject}: a token transform names its prefix and length`);
  }
  if (transform.kind === 'uuid' && (transform.prefix !== undefined || transform.length !== undefined)) {
    issues.push(`${subject}: a uuid transform takes no prefix or length`);
  }
  if (transform.kind === 'suffix' && (transform.prefix !== undefined || transform.length !== undefined)) {
    issues.push(`${subject}: a suffix transform takes no prefix or length`);
  }
  return issues;
}

/** Structural validation only; catalog agreement is checked by the amplifier plan. Empty means valid. */
export function validateReferenceAmplifier(hints) {
  const parsed = referenceAmplifierSchema.safeParse(hints);
  if (!parsed.success) return parsed.error.issues.map(issue => `${issue.path.join('.') || '(root)'}: ${issue.message}`);
  const issues = [];
  const names = Object.keys(parsed.data.tables);
  if (names.some((name, index) => index > 0 && names[index - 1] > name)) issues.push('tables: entries must be sorted by table name');
  for (const [table, hint] of Object.entries(parsed.data.tables)) {
    if (!('uniqueTransforms' in hint)) continue;
    const seen = new Set();
    for (const transform of hint.uniqueTransforms) {
      const key = `${transform.column}#${transform.key ?? ''}`;
      if (seen.has(key)) issues.push(`${table}.${transform.column}: transformed more than once`);
      seen.add(key);
      issues.push(...transformIssues(table, transform));
    }
  }
  return issues;
}

export function loadReferenceAmplifier(path = DEFAULT_REFERENCE_AMPLIFIER_PATH) {
  const hints = JSON.parse(readFileSync(path, 'utf8'));
  const issues = validateReferenceAmplifier(hints);
  if (issues.length) throw new Error(`The amplifier hints are invalid: ${issues.slice(0, 5).join('; ')}`);
  return hints;
}
