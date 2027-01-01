/* Classifarr - Copyright (C) 2024-2027 Classifarr Contributors - GPL-3.0 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// The settings of the person running the tests (signing, line endings, hooks) must not decide the outcome.
Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });

export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export function write(root, name, content) {
  mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  writeFileSync(path.join(root, name), content);
}

const newFolder = () => realpathSync.native(mkdtempSync(path.join(tmpdir(), 'classifarr-remote-check-test-')));
const remove = folder => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

/** A folder for one test, removed when the test ends. */
export function temporaryFolder(t) {
  const folder = newFolder();
  t.after(() => remove(folder));
  return folder;
}

function createRepository(root, files) {
  mkdirSync(root, { recursive: true });
  git(root, 'init', '--quiet', '--initial-branch=main');
  git(root, 'config', 'user.name', 'Test Author');
  git(root, 'config', 'user.email', 'author@example.test');
  for (const [name, content] of Object.entries(files)) write(root, name, content);
  git(root, 'add', '--all');
  git(root, 'commit', '--quiet', '--message', 'First commit');
}

function createStore(root) {
  mkdirSync(root, { recursive: true });
  git(root, 'init', '--quiet', '--bare');
}

const prepared = new Map();
process.once('exit', () => prepared.forEach(remove));

/** A repository with one commit and an empty Git store. Starting Git is slow on Windows, so each set is built once. */
export function copyOfRepository(folder, files) {
  const key = JSON.stringify(files);
  if (!prepared.has(key)) {
    const original = newFolder();
    prepared.set(key, original);
    createRepository(path.join(original, 'repo'), files);
    createStore(path.join(original, 'store.git'));
  }
  cpSync(prepared.get(key), folder, { recursive: true });
  return { repo: path.join(folder, 'repo'), store: path.join(folder, 'store.git') };
}
