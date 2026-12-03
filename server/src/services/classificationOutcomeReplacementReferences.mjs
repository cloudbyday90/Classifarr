/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { canonicalDatabaseBigintId } from './databaseIntegerValues.mjs';

const replacementField = 'replacement_classification_id';

export function hasInvalidNewReplacementReference(patch) {
  return Object.hasOwn(patch, replacementField)
    && patch[replacementField] !== null
    && canonicalDatabaseBigintId(patch[replacementField]) === null;
}

export function parseStoredOutcomeMetadata(input) {
  // PostgreSQL supplies text so a reviver can still see the exact number token.
  const storedNumbers = new WeakMap();
  const parse = value => JSON.parse(value, function (key, parsed, context) {
    if (key === replacementField && typeof parsed === 'number'
        && (!Number.isSafeInteger(parsed) || JSON.stringify(parsed) !== context.source)) {
      storedNumbers.set(this, context.source);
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
    const source = storedNumbers.get(snapshot);
    if (source !== undefined) snapshot[replacementField] = JSON.rawJSON(source);
  }
  return metadata;
}

function responseSnapshot(snapshot) {
  const stored = snapshot[replacementField];
  if (!JSON.isRawJSON(stored)) return snapshot;
  return { ...snapshot, [replacementField]: canonicalDatabaseBigintId(stored.rawJSON) };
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
