/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

const REQUEST_WINDOW_DAYS = 30;

// A failure counts until the title is evaluated again. Both times are ISO text, which sorts as time.
const LIBRARY_ITEMS = `WITH item AS MATERIALIZED (
    SELECT library_id,
      metadata->'content_categories' AS found,
      metadata #>> '{content_categories,detected_at}' AS detected_at,
      metadata->>'content_categories_failed_at' AS failed_at
    FROM media_server_items)`;

const LIBRARY_TOTALS_SQL = `${LIBRARY_ITEMS}
  SELECT library.id, library.name, library.media_type,
    COUNT(*)::int AS items,
    COUNT(item.detected_at)::int AS evaluated,
    COUNT(*) FILTER (WHERE failed_at > COALESCE(detected_at, ''))::int AS failed,
    COUNT(*) FILTER (WHERE found #>> '{evidence_available,genre_ids}' = 'true')::int AS genre_ids,
    COUNT(*) FILTER (WHERE found #>> '{evidence_available,keywords}' = 'true')::int AS keywords,
    COUNT(*) FILTER (WHERE found #>> '{evidence_available,original_language}' = 'true')::int AS original_language,
    COUNT(*) FILTER (WHERE found #>> '{evidence_available,certificate_band}' = 'true')::int AS certificate_band,
    MAX(detected_at) AS last_completed, MAX(failed_at) AS last_failed
  FROM item JOIN libraries library ON library.id = item.library_id
  GROUP BY library.id ORDER BY library.name, library.id`;

const LIBRARY_CATEGORIES_SQL = `${LIBRARY_ITEMS}
  SELECT library_id, category.type, COUNT(*)::int AS items
  FROM item CROSS JOIN LATERAL jsonb_array_elements_text(
    CASE WHEN jsonb_typeof(found->'types') = 'array' THEN found->'types' ELSE '[]'::jsonb END) AS category(type)
  WHERE library_id IS NOT NULL
  GROUP BY library_id, category.type`;

// A request replaced by a newer one for the same title is counted once, as the newer one.
const REQUESTS_SQL = `
  SELECT COUNT(*) FILTER (WHERE status IN ('detected', 'none'))::int AS evaluated,
    COUNT(*) FILTER (WHERE status = 'detected')::int AS with_categories,
    COUNT(*) FILTER (WHERE status = 'error')::int AS failed,
    MAX(created_at) FILTER (WHERE status IN ('detected', 'none')) AS last_completed,
    MAX(created_at) FILTER (WHERE status = 'error') AS last_failed
  FROM (
    SELECT created_at, metadata #>> '{contentAnalysis,status}' AS status
    FROM classification_history
    WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day')
      AND clarification_status IS DISTINCT FROM 'superseded') request`;

const EVIDENCE = Object.freeze(['genre_ids', 'keywords', 'original_language', 'certificate_band']);

const sum = (rows, field) => rows.reduce((total, row) => total + row[field], 0);

function findLastEvaluation(sources) {
  const latest = field => Math.max(0, ...sources.map(source => source[field] && Date.parse(source[field])).filter(Boolean));
  const completed = latest('last_completed');
  const failed = latest('last_failed');
  if (!completed && !failed) return null;
  return { at: new Date(Math.max(completed, failed)).toISOString(), status: failed > completed ? 'failed' : 'completed' };
}

/** What is stored about content categories: counts only, no title. */
export async function readContentCategoryReport(db) {
  const { rows: libraries } = await db.query(LIBRARY_TOTALS_SQL);
  const { rows: categories } = await db.query(LIBRARY_CATEGORIES_SQL);
  const { rows: [requests] } = await db.query(REQUESTS_SQL, [REQUEST_WINDOW_DAYS]);

  return {
    libraries: libraries.map(({ id, name, media_type, items, evaluated, failed }) => ({
      id, name, media_type, items, evaluated, failed,
      categories: Object.fromEntries(categories.filter(row => row.library_id === id).map(row => [row.type, row.items])),
    })),
    evidence: {
      evaluated: sum(libraries, 'evaluated'),
      ...Object.fromEntries(EVIDENCE.map(field => [field, sum(libraries, field)])),
    },
    requests: {
      window_days: REQUEST_WINDOW_DAYS,
      evaluated: requests.evaluated,
      with_categories: requests.with_categories,
      failed: requests.failed,
    },
    last_evaluation: findLastEvaluation([...libraries, requests]),
  };
}