/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// The one reader of the connected PostgreSQL server's version. It describes the
// server the pool talks to; the deployment type is not consulted. Read-only.

export const MINIMUM_POSTGRES_MAJOR = 18;
/** Held-outcome reason id for a server below MINIMUM_POSTGRES_MAJOR. */
export const POSTGRES_VERSION_UNSUPPORTED = 'postgres_version_unsupported';

/** `server_version_num` is major * 10000 + minor from PostgreSQL 10, and 90624 for 9.6.24. */
export function describeServerVersion(versionNum) {
  if (!Number.isSafeInteger(versionNum) || versionNum < 10000) throw new Error('postgres_version_unreadable');
  const major = Math.floor(versionNum / 10000);
  return Object.freeze({ versionNum, major, minimumMajor: MINIMUM_POSTGRES_MAJOR, supported: major >= MINIMUM_POSTGRES_MAJOR });
}

/** Display text such as `17.4`, or `9.6.24` before PostgreSQL 10. */
export function formatServerVersion(versionNum) {
  const { major } = describeServerVersion(versionNum);
  if (major >= 10) return `${major}.${versionNum % 10000}`;
  return `${major}.${Math.floor(versionNum / 100) % 100}.${versionNum % 100}`;
}

/** `queryable` is anything with `query(sql)`: a pool, a client or a migration adapter. */
export async function readDatabaseServerVersion(queryable) {
  const result = await queryable.query("SELECT current_setting('server_version_num')::int AS version_num");
  return describeServerVersion(result?.rows?.[0]?.version_num);
}
