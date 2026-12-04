/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { releaseAliasClaim } from '../../lib/releaseAliasAdmission.mjs';
import { isReleaseAliasDispatchDrained } from '../../lib/releaseAliasDispatchJournal.mjs';
import { releaseReceiptMaxEnvelopeBytes, requireReceipt } from '../../lib/classifarrReleaseReceiptWire.mjs';
import { hasConfirmedCustodyResult } from './releaseReceiptCustodyIdentity.mjs';

export const custodyInventoryLimit = 1000;

function qualifyLegacyReceipt({ records, trust }, scopes) {
  const target = releaseAliasClaim(trust.expectedBinding, '22a76b5b-d0a3-4322-b04a-000000000001').target;
  const scope = scopes.get(target);
  if (!scope) return null;
  requireReceipt(Array.isArray(records) && records.length >= 1 && records.length <= 3 &&
    records.every(record => Buffer.isBuffer(record) && record.length <= releaseReceiptMaxEnvelopeBytes),
  'Expected a bounded legacy receipt prefix.');
  const pinnedRecords = records.map(record => Buffer.from(record));
  const chain = scope.verify(pinnedRecords, { v1: trust });
  return chain.version === 'v1' ? { target, chain, records: pinnedRecords } : null;
}

function legacyState(row, { chain }) {
  if (chain.attemptId !== row.ownerId || chain.sourceRevision !== row.sourceRevision || chain.digest !== row.digest) {
    return null;
  }
  const { resultHash, journal, ...claim } = row;
  const drained = isReleaseAliasDispatchDrained(journal, claim);
  if (chain.hashes.length === 1 && Object.values(JSON.parse(journal).slots).some(Boolean)) return null;
  if (resultHash === null) return chain.hashes.length === 1 ? 'held' : 'started';
  return drained && hasConfirmedCustodyResult(chain) && resultHash === chain.hashes[2] ? 'settled' : null;
}

export function planPostgresCustodyImport(scopes, claims, inventory) {
  const blocked = new Set();
  const imports = [];
  const allHeld = () => ({ blocked: new Set(scopes.keys()), imports: [], unattributed: true });
  if (claims.length > custodyInventoryLimit || inventory.length > custodyInventoryLimit) return allHeld();
  const claimsByOperation = new Map(claims.map(row => [row.operationId, row]));
  if (claims.some(row => !scopes.has(row.target))) return allHeld();
  const received = new Set();
  for (const entry of inventory) {
    let proof;
    try { proof = qualifyLegacyReceipt(entry, scopes); } catch { return allHeld(); }
    if (!proof) return allHeld();
    const { operationId } = proof.chain;
    const row = claimsByOperation.get(operationId);
    if (!row || row.target !== proof.target || received.has(operationId)) {
      blocked.add(proof.target);
      if (row) blocked.add(row.target);
      continue;
    }
    received.add(operationId);
    let state;
    try { state = legacyState(row, proof); } catch { state = null; }
    if (state === null) blocked.add(row.target);
    else imports.push({ ...proof, ownerId: row.ownerId, state });
  }
  for (const row of claims) if (!received.has(row.operationId)) blocked.add(row.target);
  return { blocked, imports: imports.filter(proof => !blocked.has(proof.target)), unattributed: false };
}
