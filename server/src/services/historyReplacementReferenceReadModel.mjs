/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { MAX_DATABASE_BIGINT_ID } from './databaseIntegerValues.mjs';
import { OUTCOME_REPLACEMENT_ID_FIELDS } from './classificationOutcomeReplacementReferences.mjs';

const outcomePath = 'classification_details,outcome_link';

function exactLegacyReplacementSql(metadataSql, field) {
  const replacementPath = `'{${outcomePath},${field}}'`;
  const value = `(${metadataSql} #> ${replacementPath})`;
  const text = `(${metadataSql} #>> ${replacementPath})`;
  const decimal = `${text} COLLATE "C"`;
  return `CASE WHEN JSONB_TYPEOF(${value}) = 'number'
      AND ${decimal} ~ '^[1-9][0-9]{15,18}$'
      AND (OCTET_LENGTH(${text}) > 16 OR ${decimal} > '${Number.MAX_SAFE_INTEGER}')
      AND (OCTET_LENGTH(${text}) < 19 OR ${decimal} <= '${MAX_DATABASE_BIGINT_ID}')
    THEN ${text}
  END`;
}

function replacementReferencesSql(metadataSql) {
  const fields = OUTCOME_REPLACEMENT_ID_FIELDS.map(field => `'${field}', ${exactLegacyReplacementSql(metadataSql, field)}`);
  return `JSONB_STRIP_NULLS(JSONB_BUILD_OBJECT(${fields.join(', ')}))`;
}

export const historyReplacementReferencesSql = replacementReferencesSql('ch.metadata');

const eventOutcome = `(event.metadata #> '{${outcomePath}}')`;
export const historyTimelineOutcomeSql = `CASE
  WHEN JSONB_TYPEOF(${eventOutcome}) = 'object'
    THEN ${eventOutcome} || ${replacementReferencesSql('event.metadata')}
  ELSE ${eventOutcome}
END`;

export function projectHistoryReplacementReference({ history_replacement_references: references, ...row }) {
  if (!references || Object.keys(references).length === 0) return row;

  const details = row.metadata.classification_details;
  return {
    ...row,
    metadata: {
      ...row.metadata,
      classification_details: {
        ...details,
        outcome_link: { ...details.outcome_link, ...references },
      },
    },
  };
}
