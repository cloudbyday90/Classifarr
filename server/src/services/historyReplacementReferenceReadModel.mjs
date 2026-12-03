/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { MAX_DATABASE_BIGINT_ID } from './databaseIntegerValues.mjs';

const outcomePath = '{classification_details,outcome_link}';
const replacementField = 'replacement_classification_id';
const replacementPath = `'{classification_details,outcome_link,${replacementField}}'`;

function replacementReferenceSql(metadataSql) {
  const value = `(${metadataSql} #> ${replacementPath})`;
  const text = `(${metadataSql} #>> ${replacementPath})`;
  const decimal = `${text} COLLATE "C"`;
  return {
    text,
    isLargeNumericId: `JSONB_TYPEOF(${value}) = 'number'
      AND ${decimal} ~ '^[1-9][0-9]{15,18}$'
      AND (OCTET_LENGTH(${text}) > 16 OR ${decimal} > '${Number.MAX_SAFE_INTEGER}')
      AND (OCTET_LENGTH(${text}) < 19 OR ${decimal} <= '${MAX_DATABASE_BIGINT_ID}')`,
  };
}

const rowReference = replacementReferenceSql('ch.metadata');
export const historyReplacementIdTextSql = `CASE
  WHEN ${rowReference.isLargeNumericId} THEN ${rowReference.text}
END`;

const eventReference = replacementReferenceSql('event.metadata');
const eventOutcome = `(event.metadata #> '${outcomePath}')`;
export const historyTimelineOutcomeSql = `CASE
  WHEN ${eventReference.isLargeNumericId}
    THEN JSONB_SET(${eventOutcome}, '{${replacementField}}', TO_JSONB(${eventReference.text}), false)
  ELSE ${eventOutcome}
END`;

export function projectHistoryReplacementReference({ history_replacement_id_text: replacementId, ...row }) {
  if (replacementId == null) return row;

  const details = row.metadata.classification_details;
  return {
    ...row,
    metadata: {
      ...row.metadata,
      classification_details: {
        ...details,
        outcome_link: { ...details.outcome_link, [replacementField]: replacementId },
      },
    },
  };
}
