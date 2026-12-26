/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { NotFoundError, ValidationError } from '../utils/appError.mjs';
import { REQUEST_QUALITY_IDS } from '../utils/requestQuality.mjs';
import { parseCanonicalDatabaseInt32Id } from './databaseIntegerValues.mjs';
import { readSelfCheckStatus } from './libraryContentsSelfCheckStatus.mjs';
import { findVerifiedLevel } from './libraryContentsStrength.mjs';
import { TIE_RULE_IDS, readInTime } from './libraryTieRuleQuality.mjs';

export { TIE_RULE_IDS };
export const QUALITY_UNKNOWN_DETAIL = 'The request does not say whether it is for 4K.';

/** Every rule was set by hand. One that is not read leaves its titles to be asked. */
const MAXIMUM_RULES = 5000;
const WRITE_LIMITS_SQL = "SET LOCAL statement_timeout = '3s'; SET LOCAL lock_timeout = '1s'";
const RULE_COLUMNS = 'id, first_library_id, second_library_id, rule, chosen_library_id';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const toTieRule = row => ({ id: row.id, libraryIds: [row.first_library_id, row.second_library_id], rule: row.rule, chosenLibraryId: row.chosen_library_id });
const isPairOf = (libraryIds, a, b) => a !== b && libraryIds.includes(a) && libraryIds.includes(b);

const readRules = async client => (await client.query(
  `SELECT ${RULE_COLUMNS} FROM library_tie_rules ORDER BY first_library_id, second_library_id LIMIT ${MAXIMUM_RULES}`)).rows.map(toTieRule); // sql-interpolation: constants

/**
 * What administrators decided for pairs of libraries. Throws when that cannot be read in time: then nobody knows, and
 * the title has to be asked.
 *
 * @param {{ query: Function, withTransaction?: Function }} database
 * @returns {Promise<{ id: string, libraryIds: [number, number], rule: 'always' | 'by_request_quality', chosenLibraryId: number }[]>}
 */
export function readTieRules(database) {
  return readInTime(database, readRules);
}

/** The rule for these two libraries, in either order, or null. */
export function findTieRule(rules, libraryIdA, libraryIdB) {
  return rules.find(({ libraryIds }) => isPairOf(libraryIds, libraryIdA, libraryIdB)) ?? null;
}

/**
 * Which library of the pair receives a title that belongs to one of the two. It does not check that the title does.
 *
 * @param {{ rule: { libraryIds: number[], rule: string, chosenLibraryId: number } | null, requestQuality: string }} input `rule` from findTieRule
 * @returns {{ libraryId: number } | { ask: true, detail: string | null }}
 */
export function chooseByTieRule({ rule, requestQuality }) {
  if (rule?.rule === TIE_RULE_IDS.ALWAYS) return { libraryId: rule.chosenLibraryId };
  if (rule?.rule !== TIE_RULE_IDS.BY_REQUEST_QUALITY) return { ask: true, detail: null };
  if (requestQuality === REQUEST_QUALITY_IDS.UHD) return { libraryId: rule.chosenLibraryId };
  if (requestQuality === REQUEST_QUALITY_IDS.STANDARD) return { libraryId: rule.libraryIds.find(id => id !== rule.chosenLibraryId) };
  return { ask: true, detail: QUALITY_UNKNOWN_DETAIL };
}

/**
 * The lowest share at which the last test showed that a title belongs to one of these two libraries, or null when it
 * showed none.
 *
 * @param {{ pairLevels: { libraryIds: number[], levels: object[] }[] } | null} report from readReplayReport
 */
export function findPairLevel(report, libraryIdA, libraryIdB) {
  const pair = report?.pairLevels.find(({ libraryIds }) => isPairOf(libraryIds, libraryIdA, libraryIdB));
  return pair ? findVerifiedLevel(pair.levels).level : null;
}

/** Null when no current test compared the two, for example because one of them is switched off. */
function isAlike(report, [a, b]) {
  const pair = report?.pairs.find(({ libraryIds }) => isPairOf(libraryIds, a, b));
  return pair ? !pair.separable : null;
}

/**
 * The pairs of libraries that the current test could not tell apart, and after them every other pair that has a rule.
 *
 * @returns {Promise<{ libraryIds: [number, number], names: [string, string], mediaType: string, notSeparable: boolean | null,
 *   pairLevel: number | null, rule: { id: string, rule: string, chosenLibraryId: number } | null }[]>}
 *   `notSeparable`: false when the rule is no longer needed, null when that is not known now
 */
export async function readTieRulePairs(database) {
  const { mediaTypes } = await readSelfCheckStatus(database);
  const reports = new Map(mediaTypes.map(({ mediaType, report }) => [mediaType, report]));
  const alike = mediaTypes.flatMap(({ report }) => report?.pairs ?? []).filter(({ separable }) => !separable).map(({ libraryIds }) => libraryIds);
  const { rules, libraries } = await readInTime(database, async (client) => {
    const found = await readRules(client);
    const ids = [...new Set([...alike, ...found.map(({ libraryIds }) => libraryIds)].flat())];
    const { rows } = await client.query('SELECT id, name, media_type FROM libraries WHERE id = ANY($1::integer[]) LIMIT $2', [ids, ids.length]);
    return { rules: found, libraries: new Map(rows.map(library => [library.id, library])) };
  });
  const others = rules.map(({ libraryIds }) => libraryIds).filter(([a, b]) => !alike.some(pair => isPairOf(pair, a, b)));
  // A library that was deleted since the test takes its pairs with it.
  return [...alike, ...others].filter(pair => pair.every(id => libraries.has(id))).map((libraryIds) => {
    const [first, second] = libraryIds.map(id => libraries.get(id));
    const report = reports.get(first.media_type) ?? null;
    const rule = findTieRule(rules, ...libraryIds);
    return { libraryIds, names: [first.name, second.name], mediaType: first.media_type, notSeparable: isAlike(report, libraryIds),
      pairLevel: findPairLevel(report, ...libraryIds), rule: rule && { id: rule.id, rule: rule.rule, chosenLibraryId: rule.chosenLibraryId } };
  });
}

function requireTieRule({ libraryIds, rule, chosenLibraryId }) {
  const ids = Array.isArray(libraryIds) ? libraryIds.map(parseCanonicalDatabaseInt32Id) : [];
  if (ids.length !== 2 || ids.includes(null) || ids[0] === ids[1]) throw new ValidationError('Two different library IDs are required');
  if (!Object.values(TIE_RULE_IDS).includes(rule)) throw new ValidationError('The rule must be "always" or "by_request_quality"');
  const chosen = parseCanonicalDatabaseInt32Id(chosenLibraryId);
  if (!ids.includes(chosen)) throw new ValidationError('The chosen library must be one of the two libraries');
  return { first: Math.min(...ids), second: Math.max(...ids), rule, chosen };
}

const describeForAudit = rule => rule && { rule: rule.rule, chosen_library_id: rule.chosenLibraryId };
const writeAudit = (client, actorId, action, metadata) => client.query('INSERT INTO audit_log(user_id,action,metadata) VALUES ($1,$2,$3::jsonb)',
  [actorId, action, JSON.stringify(metadata)]);

/**
 * Sets the rule for a pair of libraries, or replaces the one it has. The same rule again changes nothing and leaves no
 * second entry in the audit log.
 */
export async function setTieRule(database, { libraryIds, rule, chosenLibraryId, actorId }) {
  const wanted = requireTieRule({ libraryIds, rule, chosenLibraryId });
  const pair = [wanted.first, wanted.second];
  return database.withTransaction(async (client) => {
    await client.query(WRITE_LIMITS_SQL);
    // Holding both libraries keeps them as they were checked, and lets only one change of the same pair in at a time.
    const { rows: libraries } = await client.query(
      'SELECT media_type, is_active FROM libraries WHERE id = ANY($1::integer[]) ORDER BY id LIMIT 2 FOR NO KEY UPDATE', [pair]);
    if (libraries.length !== 2 || libraries.some(({ is_active: isActive }) => isActive !== true)) {
      throw new ValidationError('Both libraries must exist and be active');
    }
    if (libraries[0].media_type !== libraries[1].media_type) throw new ValidationError('Both libraries must hold the same kind of titles');
    const { rows: [row] } = await client.query(
      `SELECT ${RULE_COLUMNS} FROM library_tie_rules WHERE first_library_id = $1 AND second_library_id = $2`, pair); // sql-interpolation: constant
    const previous = row ? toTieRule(row) : null;
    if (previous?.rule === wanted.rule && previous.chosenLibraryId === wanted.chosen) return { tieRule: previous, changed: false };
    const { rows: [saved] } = await client.query(`INSERT INTO library_tie_rules (first_library_id, second_library_id, rule, chosen_library_id, created_by)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (first_library_id, second_library_id) DO UPDATE SET rule = EXCLUDED.rule, chosen_library_id = EXCLUDED.chosen_library_id, updated_at = now()
      RETURNING ${RULE_COLUMNS}`, [...pair, wanted.rule, wanted.chosen, actorId]); // sql-interpolation: constant
    const tieRule = toTieRule(saved);
    await writeAudit(client, actorId, 'library_tie_rule_set', { tie_rule_id: tieRule.id, library_ids: pair, ...describeForAudit(tieRule),
      previous: describeForAudit(previous) });
    return { tieRule, changed: true };
  });
}

/** Removes a rule: from then on Classifarr asks which of the two libraries a title belongs to. */
export async function removeTieRule(database, { id, actorId }) {
  if (typeof id !== 'string' || !UUID.test(id)) throw new ValidationError('Invalid rule ID');
  return database.withTransaction(async (client) => {
    await client.query(WRITE_LIMITS_SQL);
    const { rows: [row] } = await client.query(`DELETE FROM library_tie_rules WHERE id = $1 RETURNING ${RULE_COLUMNS}`, [id]); // sql-interpolation: constant
    if (!row) throw new NotFoundError('Rule not found');
    const tieRule = toTieRule(row);
    await writeAudit(client, actorId, 'library_tie_rule_removed', { tie_rule_id: tieRule.id, library_ids: tieRule.libraryIds, ...describeForAudit(tieRule) });
    return tieRule;
  });
}
