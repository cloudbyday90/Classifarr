/* Classifarr - Copyright (C) 2024-2027 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { createSnapshot, sendSnapshot, SnapshotRefused } from '../remote-checks/snapshot.mjs';
import { copyOfRepository, git, temporaryFolder, write } from './fixtures/remoteCheckRepo.mjs';

const REF = 'refs/jobs/job-1';
const START = {
  '.gitignore': '.env\nprivate/\n',
  '.gitattributes': '*.mjs text eol=lf\n',
  '.env.example': 'KEY=\n',
  'changed.mjs': 'export const value = 1;\n',
  'deleted.mjs': 'export const old = true;\n',
  'before.mjs': 'export const moved = "the same content in a new place";\n',
};

function setup(t, files = START) {
  const folder = temporaryFolder(t);
  return { folder, ...copyOfRepository(folder, files) };
}

async function deliver(t, { repo, store }) {
  const snapshot = await createSnapshot({ cwd: repo });
  t.after(() => snapshot.dispose());
  await sendSnapshot(snapshot, { url: store, ref: REF });
  return snapshot;
}

/** Everything a person could notice about their repository: files, staging, branches and stored objects. */
const stateOf = repo => ({
  status: git(repo, 'status', '--porcelain'),
  index: readFileSync(path.join(repo, '.git', 'index')).toString('base64'),
  refs: git(repo, 'for-each-ref'),
  objects: readdirSync(path.join(repo, '.git', 'objects'), { recursive: true }).sort(),
});

describe('snapshot of the working folder', { concurrency: 4 }, () => {
  test('the machine receives changed, new, renamed and deleted files as they are in the working folder', async t => {
    const place = setup(t);
    write(place.repo, 'changed.mjs', 'export const value = 2;\n');
    write(place.repo, 'folder/new file.mjs', 'export const fresh = true;\n');
    rmSync(path.join(place.repo, 'deleted.mjs'));
    renameSync(path.join(place.repo, 'before.mjs'), path.join(place.repo, 'after.mjs'));

    const snapshot = await deliver(t, place);

    assert.deepEqual(git(place.store, 'ls-tree', '-r', '--name-only', REF).split('\n'),
      ['.env.example', '.gitattributes', '.gitignore', 'after.mjs', 'changed.mjs', 'folder/new file.mjs']);
    assert.equal(git(place.store, 'show', `${REF}:changed.mjs`), 'export const value = 2;');
    assert.equal(snapshot.tree, git(place.store, 'rev-parse', `${REF}^{tree}`));
    assert.equal(snapshot.base, git(place.repo, 'rev-parse', 'HEAD'));
    assert.equal(snapshot.uncommitted, true);
    assert.equal(snapshot.changedFiles, 5);
    assert.deepEqual(snapshot.newFiles, ['after.mjs', 'folder/new file.mjs']);
  });

  test('a staged change that was edited again is tested with its latest content', async t => {
    const place = setup(t);
    // Same size and same second as the staged edit: Git only notices it by the time of the staging area.
    const file = path.join(place.repo, 'changed.mjs'), second = Math.floor(Date.now() / 1000) - 10;
    git(place.repo, 'config', 'core.trustctime', 'false');
    write(place.repo, 'changed.mjs', 'export const value = 2;\n');
    utimesSync(file, second, second);
    git(place.repo, 'add', 'changed.mjs');
    utimesSync(path.join(place.repo, '.git', 'index'), second, second);
    write(place.repo, 'changed.mjs', 'export const value = 3;\n');
    utimesSync(file, second, second);

    await deliver(t, place);

    assert.equal(git(place.store, 'show', `${REF}:changed.mjs`), 'export const value = 3;');
  });

  test('a working folder without changes is tested as its last commit', async t => {
    const place = setup(t);

    const snapshot = await deliver(t, place);

    assert.equal(snapshot.commit, git(place.repo, 'rev-parse', 'HEAD'));
    assert.equal(snapshot.uncommitted, false);
    assert.equal(snapshot.changedFiles, 0);
  });

  test('ignored files stay on this computer', async t => {
    const place = setup(t);
    write(place.repo, '.env', 'KEY=secret\n');
    write(place.repo, 'private/notes.mjs', 'export const note = true;\n');
    write(place.repo, 'changed.mjs', 'export const value = 2;\n');

    await deliver(t, place);

    assert.doesNotMatch(git(place.store, 'ls-tree', '-r', '--name-only', REF), /^\.env$|private/m);
  });

  test('files, staging, branches and stored objects of the repository stay as they were', async t => {
    const place = setup(t);
    write(place.repo, 'changed.mjs', 'export const value = 2;\n');
    git(place.repo, 'add', 'changed.mjs');
    write(place.repo, 'new.mjs', 'export const fresh = true;\n');
    const before = stateOf(place.repo);

    const snapshot = await deliver(t, place);
    await snapshot.dispose();

    assert.deepEqual(stateOf(place.repo), before);
  });

  test('the temporary objects are gone after the snapshot is given up', async t => {
    const place = setup(t);
    write(place.repo, 'new.mjs', 'export const fresh = true;\n');

    const snapshot = await createSnapshot({ cwd: place.repo });
    assert.equal(existsSync(snapshot.folder), true);
    await snapshot.dispose();

    assert.equal(existsSync(snapshot.folder), false);
  });

  for (const name of ['.env.local', '.envrc', 'deep/server.pem', 'Private.KEY', 'credentials.json', 'config/token.json', 'id_ed25519_server', 'login.pfx', 'prod.env', '.npmrc', 'home/.git-credentials', 'server.ppk', 'release.jks',
    'my-credentials.json', 'client_secret_1.apps.json', 'notes/Passwords.txt', 'service-account.yaml', 'api-key.txt', 'refresh_token.json']) {
    test(`a new file named ${name} is refused`, async t => {
      const { repo } = setup(t);
      write(repo, name, 'x');

      await assert.rejects(createSnapshot({ cwd: repo }), error => {
        assert.ok(error instanceof SnapshotRefused);
        assert.deepEqual(error.reasons, [`${name}: the name suggests a password or key`]);
        return true;
      });
    });
  }

  test('program files and documents that only deal with secrets are sent', async t => {
    const { repo } = setup(t), names = ['design-tokens.json', 'docs/secrets.md', 'src/apiKeyStore.mjs', 'src/passwords.test.mjs'];
    for (const name of names) write(repo, name, 'x');

    const snapshot = await createSnapshot({ cwd: repo });
    t.after(() => snapshot.dispose());

    assert.deepEqual(snapshot.newFiles.toSorted(), names);
  });

  test('a staged new key file is refused as well', async t => {
    const { repo } = setup(t);
    write(repo, 'server.key', 'x');
    git(repo, 'add', 'server.key');

    await assert.rejects(createSnapshot({ cwd: repo }), SnapshotRefused);
  });

  test('a new key file that Git only knows by name is refused as well', async t => {
    const { repo } = setup(t);
    write(repo, 'server.key', 'x');
    git(repo, 'add', '--intent-to-add', 'server.key');

    await assert.rejects(createSnapshot({ cwd: repo }), SnapshotRefused);
  });

  test('release tags are sent along, because checks compare with earlier releases', async t => {
    const place = setup(t);
    git(place.repo, 'tag', 'v1.0.0');

    await deliver(t, place);

    assert.equal(git(place.store, 'rev-parse', 'refs/tags/v1.0.0'), git(place.repo, 'rev-parse', 'HEAD'));
  });

  test('tells which files are not part of it', async t => {
    const { repo } = setup(t);
    write(repo, 'private/notes.test.mjs', '');
    write(repo, 'new.test.mjs', '');

    const snapshot = await createSnapshot({ cwd: repo });
    t.after(() => snapshot.dispose());

    assert.deepEqual(await snapshot.missing(['new.test.mjs', 'private/notes.test.mjs', 'Changed.mjs', 'changed.mjs']), ['private/notes.test.mjs', 'Changed.mjs']);
  });

  test('a change to a file the project already has is not refused for its name', async t => {
    const place = setup(t);
    write(place.repo, '.env.example', 'KEY=\nOTHER=\n');

    await deliver(t, place);

    assert.equal(git(place.store, 'show', `${REF}:.env.example`), 'KEY=\nOTHER=');
  });

  test('a new file over the size limit is refused and one at the limit is sent', async t => {
    const { repo } = setup(t);
    write(repo, 'at-limit.bin', Buffer.alloc(5 * 1024 * 1024));
    const snapshot = await createSnapshot({ cwd: repo });
    await snapshot.dispose();
    write(repo, 'too-large.bin', Buffer.alloc(5 * 1024 * 1024 + 1));

    await assert.rejects(createSnapshot({ cwd: repo }), error => {
      assert.deepEqual(error.reasons, ['too-large.bin: larger than 5 MB']);
      return true;
    });
  });

  test('Windows line endings in the working folder arrive as the project stores them', async t => {
    const place = setup(t);
    write(place.repo, 'changed.mjs', 'export const value = 2;\r\nexport const other = 3;\r\n');

    const snapshot = await deliver(t, place);

    assert.equal(git(place.store, 'cat-file', '-s', `${snapshot.commit}:changed.mjs`), String('export const value = 2;\nexport const other = 3;\n'.length));
  });

  test('the snapshot is unsigned and carries no personal details, also when commits are signed', async t => {
    const place = setup(t);
    git(place.repo, 'config', 'commit.gpgsign', 'true');
    git(place.repo, 'config', 'gpg.program', path.join(place.folder, 'missing-signer'));
    write(place.repo, 'changed.mjs', 'export const value = 2;\n');

    const snapshot = await deliver(t, place);

    const commit = git(place.store, 'cat-file', 'commit', snapshot.commit);
    assert.doesNotMatch(commit, /gpgsig|example\.test/);
    assert.match(commit, /^author Remote check <remote-check@localhost>/m);
  });

  test('an additional working folder of the repository can be tested', async t => {
    const place = setup(t);
    const second = path.join(place.folder, 'second');
    git(place.repo, 'worktree', 'add', '--quiet', '-b', 'other', second);
    write(second, 'new.mjs', 'export const fresh = true;\n');

    await deliver(t, { ...place, repo: second });

    assert.equal(git(place.store, 'show', `${REF}:new.mjs`), 'export const fresh = true;');
  });

  test('a command started in a subfolder still tests the whole project', async t => {
    const place = setup(t, { ...START, 'server/a.mjs': 'export const a = 1;\n' });
    write(place.repo, 'new.mjs', 'export const fresh = true;\n');

    await deliver(t, { ...place, repo: path.join(place.repo, 'server') });

    assert.match(git(place.store, 'ls-tree', '-r', '--name-only', REF), /^new\.mjs$/m);
  });
});
