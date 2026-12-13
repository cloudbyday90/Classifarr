/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import fs from 'node:fs';
import path from 'node:path';

/**
 * The release map: for each published release tag, the digest of its packaged migration set
 * (the same `computeLedgerDigest` a backup manifest records), its file count and its last
 * file. CI writes it from the git tags into `database/release-migrations.json` before the
 * image is built (scripts/generate-release-migration-map.mjs); the image copies `database/`.
 * It is never fetched at runtime. A local build without it falls back to the migration name
 * and the backup's image revision.
 */

export const RELEASE_MAP_CONTRACT = 'classifarr.release-migrations.v1';
export const RELEASE_MAP_FILENAME = 'release-migrations.json';
const MAX_BYTES = 1024 * 1024;
const MAX_RELEASES = 5000;
const TAG_CORE = /^v\d{1,6}\.\d{1,6}\.\d{1,6}[a-z]?$/;
const TAG_SUFFIX = /^[0-9A-Za-z.-]{1,40}$/;
const MIGRATION = /^[A-Za-z0-9_.+-]{1,200}\.sql$/;

/** `v0.49.5-beta`, `v1.2.3`: a release tag with an optional prerelease suffix. */
function isReleaseTag(tag) {
  if (typeof tag !== 'string' || tag.length > 80) return false;
  const dash = tag.indexOf('-');
  return dash < 0 ? TAG_CORE.test(tag) : TAG_CORE.test(tag.slice(0, dash)) && TAG_SUFFIX.test(tag.slice(dash + 1));
}

/** Validates a parsed map; returns a frozen `{ releases }` or null. */
export function parseReleaseMigrationMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.contract !== RELEASE_MAP_CONTRACT
    || !Array.isArray(value.releases) || value.releases.length > MAX_RELEASES) return null;
  const releases = [];
  for (const release of value.releases) {
    if (!release || typeof release !== 'object' || !isReleaseTag(release.tag)
      || !Number.isSafeInteger(release.migrationCount) || release.migrationCount < 0
      || typeof release.ledgerDigest !== 'string' || !/^[a-f0-9]{64}$/.test(release.ledgerDigest)
      || (release.lastMigration !== null && (typeof release.lastMigration !== 'string' || !MIGRATION.test(release.lastMigration)))) {
      return null;
    }
    releases.push(Object.freeze({ tag: release.tag, migrationCount: release.migrationCount,
      ledgerDigest: release.ledgerDigest, lastMigration: release.lastMigration }));
  }
  return Object.freeze({ releases: Object.freeze(releases) });
}

/** The image's map path: `/app/database` in the image, `database/` in a checkout. */
export function resolveReleaseMapPath({ currentDir = import.meta.dirname, fileSystem = fs } = {}) {
  const docker = path.resolve(currentDir, '../../../database', RELEASE_MAP_FILENAME);
  const local = path.resolve(currentDir, '../../../../database', RELEASE_MAP_FILENAME);
  return fileSystem.existsSync(docker) ? docker : local;
}

/** The packaged map, or null when this build has none (a local build) or it does not parse. */
export function readReleaseMigrationMap({ file = resolveReleaseMapPath(), fileSystem = fs } = {}) {
  try {
    const stat = fileSystem.statSync(file);
    if (!stat.isFile() || stat.size > MAX_BYTES) return null;
    return parseReleaseMigrationMap(JSON.parse(fileSystem.readFileSync(file, 'utf8')));
  } catch {
    return null;
  }
}

/**
 * What to run after restoring a backup: the releases whose packaged migration set is exactly
 * the backup's ledger (same digest), oldest first, with the newest named. After a skipped
 * release this is the skipped release, because its files were applied before the update the
 * backup preceded. Without a map, or with no matching release, `releases` is empty and the page
 * names the update (`heldBefore`) and the image that took the backup (`buildRevision`).
 */
export function describeRestoreTarget({ map, ledgerDigest, ledgerCount = null, heldBefore = null, buildRevision = null }) {
  const releases = (map?.releases ?? []).filter(release => release.ledgerDigest === ledgerDigest
    && (ledgerCount === null || release.migrationCount === ledgerCount)).map(release => release.tag);
  return Object.freeze({
    mapAvailable: Boolean(map),
    releases: Object.freeze(releases),
    release: releases.at(-1) ?? null,
    heldBefore,
    buildRevision,
  });
}
