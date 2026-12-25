/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { ValidationError } from '../utils/appError.mjs';

/** From this stored value down, supporting evidence is reported as well. */
const HIGHEST_VALUE_WITH_SUPPORTING = 60;

/**
 * The three settings: the name used by the API, the row in `settings`, the value of a missing row,
 * and how the stored text reads and is written.
 */
const SETTINGS = Object.freeze([
  { field: 'enabled', key: 'content_analysis_enabled', missing: 'true',
    read: value => value === 'true', write: String },
  { field: 'include_supporting', key: 'content_analysis_min_confidence', missing: '75',
    read: value => Number.parseInt(value, 10) <= HIGHEST_VALUE_WITH_SUPPORTING, write: include => (include ? '60' : '75') },
  { field: 'in_ai_prompts', key: 'content_categories_in_ai_prompts', missing: 'false',
    read: value => value === 'true', write: String },
]);

export const CONTENT_CATEGORY_SETTING_KEYS = Object.freeze(SETTINGS.map(({ key }) => key));

const WRITE_SETTING = `INSERT INTO settings (key, value) VALUES ($1, $2)
  ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`;

async function readStoredValues(db, lock = '') {
  const { rows } = await db.query(
    `SELECT key, value FROM settings WHERE key = ANY($1::text[]) ${lock}`, [CONTENT_CATEGORY_SETTING_KEYS]);
  const stored = new Map(rows.map(({ key, value }) => [key, value]));
  return new Map(SETTINGS.map(({ key, missing }) => [key, stored.get(key) ?? missing]));
}

/** `{ enabled, include_supporting, in_ai_prompts }`, with defaults for missing rows. Throws when they cannot be read. */
export async function readContentCategorySettings(db) {
  const values = await readStoredValues(db);
  return Object.fromEntries(SETTINGS.map(({ field, key, read }) => [field, read(values.get(key))]));
}

/** The submitted fields only. Every one must be true or false. */
export function parseSubmittedContentCategorySettings(body) {
  const submitted = SETTINGS.filter(({ field }) => body[field] !== undefined);
  if (submitted.length === 0) throw new ValidationError('No content category setting was submitted.');
  for (const { field } of submitted) {
    if (typeof body[field] !== 'boolean') throw new ValidationError(`${field} must be true or false`);
  }
  return Object.fromEntries(submitted.map(({ field }) => [field, body[field]]));
}

/** Writes what changed and one audit entry for each change. The caller owns the transaction. */
export async function saveContentCategorySettings(client, submitted, { userId = null, ipAddress = null } = {}) {
  const values = await readStoredValues(client, 'FOR UPDATE');
  for (const { field, key, read, write } of SETTINGS) {
    const before = values.get(key);
    if (submitted[field] === undefined || submitted[field] === read(before)) continue;
    const after = write(submitted[field]);
    await client.query(WRITE_SETTING, [key, after]);
    await client.query(`INSERT INTO confidence_settings_audit
      (setting_key, old_value, new_value, changed_by, change_reason, ip_address)
      VALUES ($1, $2, $3, $4, $5, $6)`, [key, before, after, userId, 'Manual update', ipAddress]);
  }
}

/** Puts back a value from the change history. False when the key is not one of these settings. */
export async function restoreContentCategorySetting(client, key, value) {
  if (!CONTENT_CATEGORY_SETTING_KEYS.includes(key)) return false;
  await client.query(WRITE_SETTING, [key, value]);
  return true;
}
