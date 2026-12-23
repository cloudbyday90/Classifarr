/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) { return typeof value === 'object' && value !== null && !Array.isArray(value) }

/** @param {unknown} value @returns {value is number} */
function isWholeNumber(value) { return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 }

/** @param {number} versionNum @param {number} major */
function derivedVersion(versionNum, major) {
  if (major >= 10) return `${major}.${versionNum % 10000}`
  return `${major}.${Math.floor(versionNum / 100) % 100}.${versionNum % 100}`
}

/**
 * The server decides `supported`; this only presents it. An absent or malformed
 * `postgres` object is unknown, never a warning.
 * @param {unknown} postgres the `postgres` object from GET /api/system/status
 * @param {unknown} [postgresVersion] the parsed `postgresVersion` string from the same response
 */
export function getPostgresVersionPresentation(postgres, postgresVersion) {
  if (!isRecord(postgres)) return { known: false, unsupported: false, summary: '', message: '' }
  const { versionNum, major, minimumMajor, supported } = postgres
  if (!isWholeNumber(versionNum) || !isWholeNumber(major) || !isWholeNumber(minimumMajor) || typeof supported !== 'boolean') {
    return { known: false, unsupported: false, summary: '', message: '' }
  }
  const reported = typeof postgresVersion === 'string' && /^\d+(?:\.\d+){0,2}$/.test(postgresVersion)
    ? postgresVersion
    : derivedVersion(versionNum, major)
  const summary = `PostgreSQL ${minimumMajor} or newer is required. This server reports ${reported}.`
  return {
    known: true,
    unsupported: !supported,
    summary,
    message: `${summary} Embedded installs upgrade automatically; for an external server, upgrade PostgreSQL and restart Classifarr.`,
  }
}
