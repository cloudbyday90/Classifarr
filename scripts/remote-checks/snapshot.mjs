/* Classifarr - Copyright (C) 2024-2027 Classifarr Contributors - GPL-3.0 */
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const MAX_NEW_FILE_MB = 5;
const SECRET_NAME = /^(\.env.*|.+\.env|credentials\.json|token\.json|id_(rsa|dsa|ecdsa|ed25519).*|\.(npmrc|netrc|pgpass|git-credentials)|.+\.(pem|key|p12|pfx|ppk|jks|keystore))$/i;
// Programs and documents may deal with secrets; a data file named after one probably holds it.
const SECRET_DATA = /(credential|secret|password|service[-_]?account|(access|api|auth|refresh)[-_]?(key|token)).*\.(json|txt|ya?ml|ini|conf|cfg|csv|toml|xml)$/i;
const IDENTITY = { NAME: 'Remote check', EMAIL: 'remote-check@localhost' };
const run = promisify(execFile);

export class SnapshotRefused extends Error {
  constructor(reasons) {
    super(`These new files are not sent:\n${reasons.map(reason => `  ${reason}`).join('\n')}`);
    this.name = 'SnapshotRefused';
    this.reasons = reasons;
  }
}

async function git(cwd, args, { env, input = '', ...options } = {}) {
  const running = run('git', args, {
    cwd, windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...options,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env },
  });
  running.child.stdin.on('error', () => {});
  running.child.stdin.end(input);
  return (await running).stdout;
}

const names = output => output.split('\0').filter(Boolean);

/** Looks at exactly the files that would be sent, whatever way they came into the working folder. */
async function refusalReasons(root, newFiles, commit, env) {
  const sizes = await git(root, ['cat-file', '--batch-check=%(objectsize)', '-z'], { env, input: newFiles.map(name => `${commit}:${name}\0`).join('') });
  return newFiles.map((name, index) => {
    if ([SECRET_NAME, SECRET_DATA].some(rule => rule.test(path.posix.basename(name)))) return `${name}: the name suggests a password or key`;
    return Number(sizes.split('\n')[index]) > MAX_NEW_FILE_MB * 1024 * 1024 ? `${name}: larger than ${MAX_NEW_FILE_MB} MB` : null;
  }).filter(Boolean);
}
/**
 * Describes the working folder as one Git commit without touching the repository: the staging area is copied, and
 * new objects go to a temporary folder. Ignored files are never part of it. Call `dispose()` when it has been sent.
 */
export async function createSnapshot({ cwd }) {
  const root = (await git(cwd, ['rev-parse', '--show-toplevel'])).trim();

  const [head, index, objects] = (await git(root, ['rev-parse', 'HEAD', '--path-format=absolute', '--git-path', 'index', '--git-path', 'objects'])).trim().split('\n');
  const folder = await mkdtemp(path.join(tmpdir(), 'classifarr-snapshot-'));
  const dispose = () => rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  try {
    const env = { GIT_INDEX_FILE: path.join(folder, 'index'), GIT_OBJECT_DIRECTORY: path.join(folder, 'objects'), GIT_ALTERNATE_OBJECT_DIRECTORIES: objects };
    await mkdir(env.GIT_OBJECT_DIRECTORY);
    await copyFile(index, env.GIT_INDEX_FILE);
    // Git looks into a file again when it changed in the same moment as the staging area. A copy with a newer time
    // would hide such an edit, and the earlier content would be tested.
    const written = Math.floor((await stat(index)).mtimeMs / 1000);
    await utimes(env.GIT_INDEX_FILE, written, written);
    await git(root, ['-c', 'core.splitIndex=false', 'add', '--all'], { env });
    const tree = (await git(root, ['write-tree'], { env })).trim();
    const uncommitted = tree !== (await git(root, ['rev-parse', 'HEAD^{tree}'])).trim();
    const identity = Object.fromEntries(['AUTHOR', 'COMMITTER'].flatMap(role => Object.entries(IDENTITY).map(([key, value]) => [`GIT_${role}_${key}`, value])));
    const commit = uncommitted
      ? (await git(root, ['commit-tree', '--no-gpg-sign', '-p', head, '-m', 'Working folder sent to a remote check', tree], { env: { ...env, ...identity } })).trim()
      : head;
    const changes = async (...only) => names(await git(root, ['diff-tree', '-r', '--no-renames', '--name-only', '-z', ...only, head, commit], { env }));
    const [changed, newFiles] = await Promise.all([changes(), changes('--diff-filter=A')]);
    const reasons = newFiles.length ? await refusalReasons(root, newFiles, commit, env) : [];
    if (reasons.length) throw new SnapshotRefused(reasons);
    const missing = async files => {
      const sent = new Set(names(await git(root, ['ls-tree', '-r', '--name-only', '-z', commit], { env })));
      return files.filter(file => !sent.has(file));
    };
    return { root, folder, env, commit, tree, base: head, uncommitted, changedFiles: changed.length, newFiles, missing, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

/** Sends the snapshot with the release tags, and only what the other side does not have yet, to a Git store. */
export async function sendSnapshot(snapshot, { url, ref, env, timeoutMs = 300_000, signal }) {
  await git(snapshot.root, ['push', '--quiet', url, `${snapshot.commit}:${ref}`, '+refs/tags/*:refs/tags/*'], { env: { ...snapshot.env, ...env }, timeout: timeoutMs, signal });
}
