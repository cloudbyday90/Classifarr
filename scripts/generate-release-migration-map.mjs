/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
/*
 * Writes database/release-migrations.json: for every `v*` release tag reachable from HEAD, the
 * digest of its packaged migration set (the same digest a pre-update backup manifest records
 * as `ledgerDigest`), its file count and its last file. CI runs this before `docker build`, and
 * the image copies `database/`, so a restored backup can name the release to run afterwards
 * without network access. Dependency-free: the release job runs it before installing packages.
 *
 *   node scripts/generate-release-migration-map.mjs [--output <file>] [--require]
 *
 * Without full history or tags it writes nothing and exits 0, unless --require is given.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareReleaseTags } from './migration-rules.mjs';

export const RELEASE_MAP_CONTRACT = 'classifarr.release-migrations.v1';
const TAG_CORE = /^v\d{1,6}\.\d{1,6}\.\d{1,6}[a-z]?$/;
const TAG_SUFFIX = /^[0-9A-Za-z.-]{1,40}$/;

/** `v0.49.5-beta`, `v1.2.3`: the release tags the map lists (the runtime reader accepts the same). */
export function isReleaseTag(tag) {
  if (typeof tag !== 'string' || tag.length > 80) return false;
  const dash = tag.indexOf('-');
  return dash < 0 ? TAG_CORE.test(tag) : TAG_CORE.test(tag.slice(0, dash)) && TAG_SUFFIX.test(tag.slice(dash + 1));
}

/** The backup manifest's ledger digest (server/src/services/preContractDump/manifest.mjs computeLedgerDigest). */
export function ledgerDigestOf(filenames) {
  const sorted = [...filenames].map(String).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash('sha256').update(`classifarr.schema-ledger.v1\n${sorted.join('\n')}`).digest('hex');
}

/** The migration runner's order (server/src/config/migrations.mjs compareMigrations). */
function migrationSortKey(filename) {
  const stamp = filename.match(/^(\d{8}_\d{6})_/);
  if (stamp) return stamp[1];
  const numeric = filename.match(/^(\d+)_/);
  return numeric ? `00000000_000000_${numeric[1].padStart(10, '0')}` : filename;
}

export function compareMigrationFiles(a, b) {
  const order = migrationSortKey(a).localeCompare(migrationSortKey(b));
  return order === 0 ? a.localeCompare(b) : order;
}

/** One release's entry from its packaged migration file names. */
export function describeRelease(tag, files) {
  const sql = files.filter(name => name.endsWith('.sql')).sort(compareMigrationFiles);
  return { tag, migrationCount: sql.length, ledgerDigest: ledgerDigestOf(sql), lastMigration: sql.at(-1) ?? null };
}

/**
 * The map from `git(args)` (returns `{ status, stdout }`). Returns `{ map }` or `{ skipped: reason }`
 * when the history is shallow or no release tag is reachable.
 */
export function buildReleaseMigrationMap(git) {
  const shallow = git(['rev-parse', '--is-shallow-repository']);
  if (shallow.status !== 0) return { skipped: 'git history is unavailable' };
  if (shallow.stdout.trim() === 'true') return { skipped: 'the checkout is shallow' };
  const lines = result => (result.status === 0 ? result.stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean) : null);
  const tags = (lines(git(['tag', '--merged', 'HEAD', '--list', 'v*'])) ?? []).filter(isReleaseTag);
  if (tags.length === 0) return { skipped: 'no release tag is reachable' };
  const releases = [];
  for (const tag of [...new Set(tags)].sort(compareReleaseTags)) {
    const listed = lines(git(['ls-tree', '--name-only', tag, '--', 'database/migrations/']));
    if (listed === null) return { skipped: `the files of ${tag} cannot be listed` };
    releases.push(describeRelease(tag, listed.map(name => name.split('/').at(-1))));
  }
  return { map: { contract: RELEASE_MAP_CONTRACT, releases } };
}

function runGit(args) {
  const result = spawnSync('git', args, { encoding: 'utf8', shell: false });
  return { status: result.status ?? 1, stdout: result.stdout ?? '' };
}

// Plain checks rather than import.meta.main/dirname, so the runner's default Node version runs it too.
const selfPath = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === selfPath) {
  const args = process.argv.slice(2);
  const outputIndex = args.indexOf('--output');
  const output = path.resolve(outputIndex >= 0 ? args[outputIndex + 1] ?? '' : path.join(path.dirname(selfPath), '../database/release-migrations.json'));
  const result = buildReleaseMigrationMap(runGit);
  if (result.skipped) {
    process.stdout.write(`Release migration map not written: ${result.skipped}.\n`);
    process.exitCode = args.includes('--require') ? 1 : 0;
  } else {
    fs.writeFileSync(output, `${JSON.stringify(result.map, null, 2)}\n`);
    process.stdout.write(`Release migration map written: ${result.map.releases.length} release(s) to ${path.relative(process.cwd(), output)}.\n`);
  }
}
