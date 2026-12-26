/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, jest, test } from '@jest/globals';
import { createInventoryDescriptionIsolationRepository } from '../../services/inventoryDescriptionIsolationRepository.mjs';

const identity = { provider: 'ollama', model: 'test:latest', digest: 'a'.repeat(64), dimensions: 3 };
const hash = 'b'.repeat(64);
test('validates scope before parameterized queries and never retains descriptions', async () => {
  const query = jest.fn(async () => ({ rows: [{ description_hash: hash, attempts: 0, due: false, retry_at_us: 1 }] }));
  const repository = createInventoryDescriptionIsolationRepository({ query });
  expect(await repository.read(identity, [hash])).toEqual(new Map([[hash, { attempts: 0, due: false }]]));
  await repository.defer(identity, [hash], { code: 'batch', attempts: 0, delayMs: 60000 });
  expect(query.mock.calls[1][1]).toEqual([expect.any(String), 'test:latest', identity.digest, 3, [hash], 0, 'batch', 60000]);
  expect(query.mock.calls[1][0]).toContain('<= 20000');
  await repository.clear(identity, [hash]);
  await repository.pruneExpired();
  expect(query.mock.calls[3][0]).toContain('LIMIT 1000');
  const count = query.mock.calls.length;
  expect(await repository.read(identity, [])).toEqual(new Map());
  await repository.clear(identity, []);
  expect(query).toHaveBeenCalledTimes(count);
  for (const hashes of [[hash, hash], ['PRIVATE'], new Array(2), Array.from({ length: 100001 }, (_, index) => String(index).padStart(64, '0'))]) {
    await expect(repository.read(identity, hashes)).rejects.toThrow('description_isolation_hashes_invalid');
  }
  expect(query).toHaveBeenCalledTimes(count);
});

test('many descriptions are asked for in parts of one shared read, and the oldest retry of all parts comes first', async () => {
  const hashes = Array.from({ length: 5002 }, (_, index) => String(index).padStart(64, '0'));
  const retries = new Map([[hashes[1], 30], [hashes[4999], 20], [hashes[5000], 10], [hashes[5001], 20]]);
  const read = jest.fn(async (_sql, parameters) => ({ rows: parameters[4].filter(value => retries.has(value))
    .map(value => ({ description_hash: value, attempts: 1, due: true, retry_at_us: retries.get(value) })) }));
  const query = jest.fn(async () => ({ rows: [] })), readTogether = jest.fn(callback => callback(read));
  const repository = createInventoryDescriptionIsolationRepository({ query, readTogether });
  expect([...(await repository.read(identity, hashes)).keys()]).toEqual([hashes[5000], hashes[4999], hashes[5001], hashes[1]]);
  expect(readTogether).toHaveBeenCalledTimes(1); expect(query).not.toHaveBeenCalled();
  expect(read.mock.calls.map(([, parameters]) => parameters[4].length)).toEqual([5000, 2]);
  await repository.clear(identity, hashes);
  expect(query.mock.calls.flatMap(([, parameters]) => parameters[4])).toEqual(hashes);
  expect(query).toHaveBeenCalledTimes(2);
});

test.each([
  { description_hash: 'c'.repeat(64), attempts: 0, due: true, retry_at_us: 1 },
  { description_hash: hash, attempts: 8, due: true, retry_at_us: 1 },
  { description_hash: hash, attempts: 1, due: 'true', retry_at_us: 1 },
  { description_hash: hash, attempts: 1, due: true },
])('rejects malformed or cross-scope stored state %#', async row => {
  const repository = createInventoryDescriptionIsolationRepository({ query: async () => ({ rows: [row] }) });
  await expect(repository.read(identity, [hash])).rejects.toThrow('description_isolation_state_invalid');
});

test('rejects duplicate stored state and incomplete capacity admission', async () => {
  const row = { description_hash: hash, attempts: 0, due: true, retry_at_us: 1 };
  const query = jest.fn(async () => ({ rows: [row, row] }));
  const repository = createInventoryDescriptionIsolationRepository({ query });
  await expect(repository.read(identity, [hash])).rejects.toThrow('description_isolation_state_invalid');
  query.mockResolvedValue({ rows: [] });
  await expect(repository.defer(identity, [hash], { code: 'batch', attempts: 0, delayMs: 60000 })).rejects.toThrow('description_isolation_capacity_exceeded');
  for (const bad of [{ code: 'transport' }, { attempts: 8 }, { delayMs: 0 }, { delayMs: 3600001 }]) {
    await expect(repository.defer(identity, [hash], { code: 'batch', attempts: 0, delayMs: 60000, ...bad })).rejects.toThrow('description_isolation_record_invalid');
  }
});
