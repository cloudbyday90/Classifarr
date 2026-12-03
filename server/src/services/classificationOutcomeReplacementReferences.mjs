/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { canonicalDatabaseBigintId } from './databaseIntegerValues.mjs';

export const OUTCOME_REPLACEMENT_ID_FIELDS = Object.freeze([
  'replacement_classification_id',
  'replacement_task_id',
]);

export function invalidNewReplacementReferenceReason(patch) {
  for (const field of OUTCOME_REPLACEMENT_ID_FIELDS) {
    if (Object.hasOwn(patch, field) && patch[field] !== null && canonicalDatabaseBigintId(patch[field]) === null) {
      return `invalid_${field}`;
    }
  }
  return null;
}

export function parseStoredOutcomeMetadata(input) {
  // PostgreSQL supplies text so a reviver can still see the exact number token.
  const storedNumbers = new WeakMap();
  const parse = value => JSON.parse(value, function (key, parsed, context) {
    if (OUTCOME_REPLACEMENT_ID_FIELDS.includes(key) && typeof parsed === 'number'
        && (!Number.isSafeInteger(parsed) || JSON.stringify(parsed) !== context.source)) {
      const references = storedNumbers.get(this) ?? {};
      references[key] = context.source;
      storedNumbers.set(this, references);
    }
    return parsed;
  });
  let metadata = typeof input === 'string' ? parse(input) : input;
  // Older rows can store the metadata object as a JSONB string.
  if (typeof metadata === 'string') {
    try {
      metadata = parse(metadata);
    } catch (error) {
      if (error instanceof SyntaxError) return {};
      throw error;
    }
  }
  if (!metadata || typeof metadata !== 'object') return {};

  const details = metadata.classification_details;
  const path = details?.outcome_path;
  const transitions = Array.isArray(path?.transitions) ? path.transitions : [];
  for (const snapshot of [details?.outcome_link, path?.first_outcome, path?.latest_outcome, ...transitions]) {
    const references = storedNumbers.get(snapshot);
    if (references) {
      for (const [field, source] of Object.entries(references)) {
        snapshot[field] = JSON.rawJSON(source);
      }
    }
  }
  return metadata;
}

function responseSnapshot(snapshot) {
  let response = snapshot;
  for (const field of OUTCOME_REPLACEMENT_ID_FIELDS) {
    const stored = snapshot[field];
    if (JSON.isRawJSON(stored)) {
      response = { ...response, [field]: canonicalDatabaseBigintId(stored.rawJSON) };
    }
  }
  return response;
}

export function outcomeResponseReferences(outcome, path) {
  return {
    outcome: responseSnapshot(outcome),
    outcomePath: {
      ...path,
      first_outcome: responseSnapshot(path.first_outcome),
      latest_outcome: responseSnapshot(path.latest_outcome),
      transitions: path.transitions.map(responseSnapshot),
    },
  };
}
