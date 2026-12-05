/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';

/** Deterministic JSON for the local gateway custody records and their typed fields. */
export function gatewayCustodyJson(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    requireReceipt(Number.isSafeInteger(value) && !Object.is(value, -0), 'Invalid gateway custody integer.');
    return String(value);
  }
  if (Array.isArray(value)) return `[${Array.from(value, gatewayCustodyJson).join(',')}]`;
  requireReceipt(value && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null),
    'Invalid gateway custody value.');
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${gatewayCustodyJson(value[key])}`).join(',')}}`;
}
