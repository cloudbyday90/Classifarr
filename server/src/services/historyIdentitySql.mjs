/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
/** Which title a History row is about. The index idx_classification_history_canonical_outcome must match it exactly. */
export const historyIdentitySql = (alias) => `
  CASE
    WHEN ${alias}.tmdb_id IS NOT NULL
      THEN 'tmdb:' || ${alias}.media_type || ':' || ${alias}.tmdb_id::text
    ELSE
      'title:' || ${alias}.media_type || ':' || LOWER(TRIM(${alias}.title)) || ':' || COALESCE(${alias}.year::text, '')
  END
`;
