/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, jest, test } from '@jest/globals';
import { createInventoryDescriptionVectorCache } from '../../services/inventoryDescriptionVectorCache.mjs';

const identity = { provider: 'ollama', model: 'test:latest', digest: 'a'.repeat(64), dimensions: 3 };
const hashes = count => Array.from({ length: count }, (_, index) => String(index).padStart(64, '0'));
const everyThird = parameters => parameters[4].filter(hash => Number(hash) % 3 === 0).map(description_hash => ({ description_hash }));

test('looks many descriptions up in parts of one shared read', async () => {
  const read = jest.fn(async (_sql, parameters) => ({ rows: everyThird(parameters) }));
  const query = jest.fn(), readTogether = jest.fn(callback => callback(read)), requested = hashes(10001);
  const present = await createInventoryDescriptionVectorCache({ query, readTogether }).findPresent(identity, requested);
  expect([...present]).toEqual(requested.filter((_, index) => index % 3 === 0));
  expect(read.mock.calls.map(([, parameters]) => parameters[4].length)).toEqual([5000, 5000, 1]);
  expect(readTogether).toHaveBeenCalledTimes(1);
  expect(query).not.toHaveBeenCalled();
});

test('gives no partial answer when a later part fails or answers for another description', async () => {
  const query = jest.fn(async (_sql, parameters) => ({ rows: everyThird(parameters) }));
  const cache = createInventoryDescriptionVectorCache({ query });
  query.mockResolvedValueOnce({ rows: [] }).mockRejectedValueOnce(new Error('statement timeout'));
  await expect(cache.findPresent(identity, hashes(5001))).rejects.toThrow('statement timeout');
  query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ description_hash: hashes(1)[0] }] });
  await expect(cache.findPresent(identity, hashes(5001))).rejects.toThrow('inventory_description_cache_scope_invalid');
});

test('refuses more descriptions than Classifarr supports before it asks the database', async () => {
  const query = jest.fn();
  await expect(createInventoryDescriptionVectorCache({ query }).findPresent(identity, hashes(100001))).rejects.toThrow('inventory_description_hashes_invalid');
  expect(query).not.toHaveBeenCalled();
});