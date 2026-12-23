/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import fs, { constants } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
// The storage root is trusted composition (a fixed default or the operator's environment),
// never HTTP input. Every name below it is built here from a fixed grammar; no request can
// choose a path. The directory and each file are checked private before use.

/** Inside the host-mounted appdata, beside `/app/data/backups` and the PostgreSQL data directory. */
export const DEFAULT_PRE_CONTRACT_DUMP_ROOT = '/app/data/schema-upgrade-backups';

/** `SCHEMA_UPGRADE_BACKUP_DIR` overrides the location, as `BACKUP_DIR` and `LOG_DIR` do for theirs. */
export function resolvePreContractDumpRoot(environment = process.env) {
  return path.resolve(environment.SCHEMA_UPGRADE_BACKUP_DIR || DEFAULT_PRE_CONTRACT_DUMP_ROOT);
}

const ID = /^(pcd|pca)-(\d{8}T\d{6}Z)-([a-f0-9]{8})$/;
// `.restore.json` marks a dump whose restore is in progress (see preContractRestore/records.mjs).
const SUFFIXES = Object.freeze({
  '.dump': 'dump', '.dump.partial': 'dump_partial',
  '.manifest.json': 'manifest', '.manifest.json.partial': 'manifest_partial',
  '.restore.json': 'restore_marker', '.restore.json.partial': 'restore_marker_partial',
});
const MAX_JSON_BYTES = 16 * 1024;

/** `pcd-…` names a dump, `pca-…` an attestation (saved in the work row). The time part sorts by creation. */
export function newEntryId(prefix, now = new Date()) {
  if (!['pcd', 'pca'].includes(prefix)) throw new Error('pre_contract_entry_prefix_invalid');
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return `${prefix}-${stamp}-${randomBytes(4).toString('hex')}`;
}

export const isDumpId = value => typeof value === 'string' && ID.test(value) && value.startsWith('pcd-');
export const isAttestationId = value => typeof value === 'string' && ID.test(value) && value.startsWith('pca-');

/** Recognised entry `{ id, kind }`, or null for any name this module did not create. */
export function classifyEntry(name) {
  for (const [suffix, kind] of Object.entries(SUFFIXES).sort((a, b) => b[0].length - a[0].length)) {
    if (!name.endsWith(suffix)) continue;
    const id = name.slice(0, -suffix.length);
    return isDumpId(id) ? { id, kind } : null;
  }
  return null;
}

/**
 * The backup directory: mode 0700, files 0600, owned by this process's user. Writes are
 * atomic: a `.partial` file, fsync, rename, then a directory fsync on Linux (the migration
 * diagnostic store's procedure). Owner and mode checks are skipped on Windows, where
 * POSIX modes do not exist; the backup itself only runs on Linux.
 */
export function createPreContractStorage({ root = resolvePreContractDumpRoot(), fileSystem = fs,
  platform = process.platform, euid = process.geteuid?.() } = {}) {
  const resolvedRoot = path.resolve(root);
  const posix = platform !== 'win32';
  const flags = (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0);
  const unsafe = () => new Error('storage_unavailable');
  const entryPath = name => {
    if (!classifyEntry(name)) throw new Error('pre_contract_entry_invalid');
    return path.join(resolvedRoot, name);
  };
  function assertPrivate(stat, directory) {
    if (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) throw unsafe();
    if (posix && (stat.uid !== euid || (stat.mode & 0o077))) throw unsafe();
  }
  async function checkRoot() {
    const stat = await fileSystem.lstat(resolvedRoot);
    if (stat.isSymbolicLink()) throw unsafe();
    assertPrivate(stat, true);
    if (await fileSystem.realpath(resolvedRoot) !== resolvedRoot) throw unsafe();
  }
  async function syncDirectory() {
    if (platform !== 'linux') return;
    const directory = await fileSystem.open(resolvedRoot, constants.O_RDONLY | flags);
    try { await directory.sync(); } finally { await directory.close(); }
  }
  async function exists() {
    try { await fileSystem.lstat(resolvedRoot); return true; } catch (error) {
      if (error?.code === 'ENOENT') return false;
      throw unsafe();
    }
  }

  return {
    root: resolvedRoot,
    path: entryPath,
    /** Creates the directory (never its parents) and checks it. Throws `storage_unavailable`. */
    async prepare() {
      try { await fileSystem.mkdir(resolvedRoot, { mode: 0o700 }); } catch (error) {
        if (error?.code !== 'EEXIST') throw unsafe();
      }
      try { await checkRoot(); } catch { throw unsafe(); }
      return resolvedRoot;
    },
    /** `missing`, `ok`, or throws `storage_unavailable` for an unsafe directory. */
    async inspect() {
      if (!await exists()) return 'missing';
      try { await checkRoot(); } catch { throw unsafe(); }
      return 'ok';
    },
    /** Recognised entries only, sorted by name. An absent directory has none. */
    async list() {
      if (await this.inspect() === 'missing') return [];
      const names = await fileSystem.readdir(resolvedRoot);
      return names.map(name => ({ name, ...classifyEntry(name) })).filter(entry => entry.kind).sort((a, b) => a.name.localeCompare(b.name));
    },
    /** A new private file, created exclusively; never follows a link. */
    async createExclusive(name) {
      const file = entryPath(name);
      const handle = await fileSystem.open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | flags, 0o600);
      try { assertPrivate(await handle.stat(), false); } finally { await handle.close(); }
      return file;
    },
    /** Size of a private regular file, or null when absent. */
    async stat(name) {
      try {
        const stat = await fileSystem.lstat(entryPath(name));
        assertPrivate(stat, false);
        return { bytes: stat.size };
      } catch (error) {
        if (error?.code === 'ENOENT') return null;
        throw unsafe();
      }
    },
    async syncFile(name) {
      const handle = await fileSystem.open(entryPath(name), constants.O_RDWR | flags);
      try { assertPrivate(await handle.stat(), false); await handle.sync(); } finally { await handle.close(); }
    },
    async rename(from, to) {
      await fileSystem.rename(entryPath(from), entryPath(to));
      await syncDirectory();
    },
    syncDirectory,
    /** Removes one recognised entry; an absent one is not an error. */
    async remove(name) {
      try { await fileSystem.unlink(entryPath(name)); } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
    },
    /** Atomic JSON write: `<name>.partial`, fsync, rename, directory fsync. */
    async writeJsonAtomic(name, value) {
      const data = `${JSON.stringify(value, null, 2)}\n`;
      if (Buffer.byteLength(data) > MAX_JSON_BYTES) throw new Error('pre_contract_entry_too_large');
      const partial = `${name}.partial`;
      let handle;
      try {
        handle = await fileSystem.open(entryPath(partial), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | flags, 0o600);
        assertPrivate(await handle.stat(), false);
        await handle.writeFile(data, 'utf8');
        await handle.sync();
        await handle.close();
        handle = undefined;
        await fileSystem.rename(entryPath(partial), entryPath(name));
        await syncDirectory();
      } finally {
        await handle?.close().catch(() => {}); // swallow-error: cleanup must not replace the original write failure.
        await fileSystem.unlink(entryPath(partial)).catch(() => {}); // swallow-error: only our own partial file; absent after a successful rename.
      }
    },
    /** A small private JSON file, or null when absent, unreadable or malformed. */
    async readJson(name) {
      let handle;
      try {
        const before = await fileSystem.lstat(entryPath(name));
        assertPrivate(before, false);
        if (before.size > MAX_JSON_BYTES) return null;
        handle = await fileSystem.open(entryPath(name), constants.O_RDONLY | flags);
        const stat = await handle.stat();
        assertPrivate(stat, false);
        if (stat.dev !== before.dev || stat.ino !== before.ino) return null;
        const buffer = Buffer.alloc(MAX_JSON_BYTES + 1);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        if (bytesRead > MAX_JSON_BYTES) return null;
        return JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'));
      } catch {
        return null;
      } finally {
        await handle?.close().catch(() => {}); // swallow-error: the read result is already decided.
      }
    },
    /** Free bytes for an unprivileged writer, on the directory or, before it exists, its parent. */
    async availableBytes(statfs = fileSystem.statfs?.bind(fileSystem)) {
      if (typeof statfs !== 'function') throw unsafe();
      const target = await exists() ? resolvedRoot : path.dirname(resolvedRoot);
      const stats = await statfs(target);
      return Number(stats.bavail) * Number(stats.bsize);
    },
  };
}
