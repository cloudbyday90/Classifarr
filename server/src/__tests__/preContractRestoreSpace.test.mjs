/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';
import { assessRestoreSpace, readDatabaseFreeBytes } from '../services/preContractRestore/space.mjs';

const GIB = 1024 ** 3;
const database = (host, answer = { rows: [{ directory: '/app/data/postgres' }] }) => ({ pool: { options: { host } },
  query: jest.fn(async () => { if (answer instanceof Error) throw answer; return answer; }) });

describe('free space for a restore', () => {
  test.each(['localhost', '127.0.0.1', '::1', '/run/postgresql'])('a bundled database at %s: the free space of its data folder', async host => {
    const statfs = jest.fn(async () => ({ bavail: 5n, bsize: 4096n }));
    expect(await readDatabaseFreeBytes({ database: database(host), statfs })).toBe(20_480);
    expect(statfs).toHaveBeenCalledWith('/app/data/postgres');
  });

  test('a database on another server is never asked: its disk is not this one', async () => {
    const statfs = jest.fn();
    for (const host of ['db.example', '192.0.2.10', undefined]) {
      const remote = database(host);
      expect(await readDatabaseFreeBytes({ database: remote, statfs })).toBeNull();
      expect(remote.query).not.toHaveBeenCalled();
    }
    expect(statfs).not.toHaveBeenCalled();
  });

  test('unknown when the setting may not be read, or its folder is not on this system', async () => {
    const missing = async () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); };
    expect(await readDatabaseFreeBytes({ database: database('localhost', new Error('permission denied')), statfs: missing })).toBeNull();
    expect(await readDatabaseFreeBytes({ database: database('localhost', { rows: [{ directory: null }] }), statfs: missing })).toBeNull();
    expect(await readDatabaseFreeBytes({ database: database('localhost'), statfs: missing })).toBeNull();
    expect(await readDatabaseFreeBytes({ database: database('localhost'), statfs: async () => ({}) })).toBeNull();
  });

  test('needs the size of the database plus a fifth and 1 GiB; unknown free space does not refuse', () => {
    const needed = Math.ceil(10 * GIB * 1.2) + GIB;
    expect(assessRestoreSpace({ databaseBytes: 10 * GIB, freeBytes: needed })).toEqual({ enough: true, neededBytes: needed, availableBytes: needed });
    expect(assessRestoreSpace({ databaseBytes: 10 * GIB, freeBytes: needed - 1 }).enough).toBe(false);
    expect(assessRestoreSpace({ databaseBytes: 10 * GIB, freeBytes: null })).toEqual({ enough: true, neededBytes: needed, availableBytes: null });
  });
});
