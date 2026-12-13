/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildReleaseMigrationMap, describeRelease, isReleaseTag, ledgerDigestOf, RELEASE_MAP_CONTRACT }
  from '../generate-release-migration-map.mjs';

const SCRIPT = fileURLToPath(new URL('../generate-release-migration-map.mjs', import.meta.url));

/** A fake `git(args)` over `{ tag: [files] }`. */
function fakeGit(releases, { shallow = 'false', listFails = null } = {}) {
  const calls = [];
  const git = args => {
    calls.push(args);
    if (args[0] === 'rev-parse') return { status: 0, stdout: `${shallow}\n` };
    if (args[0] === 'tag') return { status: 0, stdout: Object.keys(releases).join('\n') };
    if (args[0] === 'ls-tree') {
      if (args[2] === listFails) return { status: 128, stdout: '' };
      return { status: 0, stdout: (releases[args[2]] ?? []).map(name => `database/migrations/${name}`).join('\n') };
    }
    return { status: 1, stdout: '' };
  };
  return { git, calls };
}

test('release tags with and without prerelease suffixes are accepted; anything else is not', () => {
  for (const tag of ['v1.2.3', 'v0.49.5-beta', 'v0.47.0c-beta', 'v2.0.0-rc.1']) assert.equal(isReleaseTag(tag), true, tag);
  for (const tag of ['1.2.3', 'v1.2', 'v1.2.3-', 'v1.2.3-beta!', 'vx.1.2', `v1.2.3-${'a'.repeat(41)}`, null]) {
    assert.equal(isReleaseTag(tag), false, String(tag));
  }
});

test('a release lists its packaged .sql files in runner order, with the backup manifest digest', () => {
  const entry = describeRelease('v1.0.0', ['20260102_000000_b.sql', '001_init.sql', 'README.md', '20260101_000000_a.sql']);
  assert.deepEqual(entry, { tag: 'v1.0.0', migrationCount: 3, lastMigration: '20260102_000000_b.sql',
    ledgerDigest: ledgerDigestOf(['001_init.sql', '20260101_000000_a.sql', '20260102_000000_b.sql']) });
  // The digest is order-independent, as the manifest's ledger digest is.
  assert.equal(ledgerDigestOf(['b.sql', 'a.sql']), ledgerDigestOf(['a.sql', 'b.sql']));
  assert.match(entry.ledgerDigest, /^[a-f0-9]{64}$/);
  assert.equal(describeRelease('v0.0.1', []).lastMigration, null);
});

test('the map holds every reachable release in semantic order, prerelease before its release', () => {
  const { git } = fakeGit({
    'v1.0.0': ['001_a.sql'],
    'v1.1.0-beta': ['001_a.sql', '002_b.sql'],
    'v1.1.0': ['001_a.sql', '002_b.sql'],
    'v0.9.0': [],
    'not-a-release': ['x.sql'],
  });
  const { map } = buildReleaseMigrationMap(git);
  assert.equal(map.contract, RELEASE_MAP_CONTRACT);
  assert.deepEqual(map.releases.map(release => release.tag), ['v0.9.0', 'v1.0.0', 'v1.1.0-beta', 'v1.1.0']);
  // Two releases with the same packaged set share a digest; the reader names the newest.
  assert.equal(map.releases[2].ledgerDigest, map.releases[3].ledgerDigest);
});

test('a shallow checkout, no reachable tag or an unlistable tag writes nothing', () => {
  assert.deepEqual(buildReleaseMigrationMap(fakeGit({ 'v1.0.0': [] }, { shallow: 'true' }).git), { skipped: 'the checkout is shallow' });
  assert.deepEqual(buildReleaseMigrationMap(fakeGit({}).git), { skipped: 'no release tag is reachable' });
  assert.deepEqual(buildReleaseMigrationMap(fakeGit({ 'v1.0.0': [] }, { listFails: 'v1.0.0' }).git),
    { skipped: 'the files of v1.0.0 cannot be listed' });
  assert.deepEqual(buildReleaseMigrationMap(() => ({ status: 128, stdout: '' })), { skipped: 'git history is unavailable' });
});

test('the command writes the map for this checkout, or exits 0 without one unless --require', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'release-map-'));
  try {
    const output = path.join(directory, 'release-migrations.json');
    const result = spawnSync(process.execPath, [SCRIPT, '--output', output], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    if (fs.existsSync(output)) {
      const written = JSON.parse(fs.readFileSync(output, 'utf8'));
      assert.equal(written.contract, RELEASE_MAP_CONTRACT);
      assert.ok(written.releases.every(release => isReleaseTag(release.tag)));
    } else {
      assert.match(result.stdout, /not written/);
      const required = spawnSync(process.execPath, [SCRIPT, '--output', output, '--require'], { encoding: 'utf8' });
      assert.equal(required.status, 1);
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
