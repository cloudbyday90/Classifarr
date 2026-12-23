/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { yieldEventLoop } from '../utils/yieldEventLoop.mjs';
import { validateInventoryVector } from './inventoryVectorValidation.mjs';
import { parseInventoryDescriptionVector } from './inventoryDescriptionVectorParsing.mjs';
import { observeInventoryVectorBatch } from './inventoryVectorReadDiagnostics.mjs';

export function decodeInventoryDescriptionVectorRows(rows, representation) {
  const vectors = new Map(rows.map(row => [row.description_hash,
    validateInventoryVector(parseInventoryDescriptionVector(row.embedding), representation.dimensions)]));
  observeInventoryVectorBatch('decode', rows, representation.dimensions);
  return vectors;
}

const DECODE_BATCH_ROWS = 256;

/** Same complete map as above, letting other work run between bounded batches. */
export async function decodeInventoryDescriptionVectorBatches(rows, representation, { signal } = {}) {
  const vectors = new Map();
  for (let offset = 0; offset < rows.length; offset += DECODE_BATCH_ROWS) {
    await yieldEventLoop(signal);
    const batch = decodeInventoryDescriptionVectorRows(rows.slice(offset, offset + DECODE_BATCH_ROWS), representation);
    for (const [hash, vector] of batch) vectors.set(hash, vector);
  }
  await yieldEventLoop(signal);
  return vectors;
}
