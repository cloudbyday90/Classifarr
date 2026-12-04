/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { decodeReceiptEnvelope } from '../../lib/classifarrReleaseReceiptV2.mjs';
import { receiptPhases, receiptSchema, releaseReceiptOperationId, requireReceipt } from '../../lib/classifarrReleaseReceiptWire.mjs';
import { qualifyCustodyScope } from './releaseReceiptCustodyIdentity.mjs';
import { exportLegacyCutoverEvidence } from './releaseReceiptCutoverExport.mjs';
import { custodyInventoryLimit, planPostgresCustodyImport } from './releaseReceiptPostgresCustodyInventory.mjs';

const schema = 'classifarr.legacy-release-custody-assessment.v1';

function indexTrust(trust) {
  requireReceipt(Array.isArray(trust) && trust.length <= custodyInventoryLimit, 'Expected a bounded receipt trust inventory.');
  const bindings = new Map();
  for (const expected of trust) {
    const id = releaseReceiptOperationId(expected.expectedBinding);
    requireReceipt(!bindings.has(id), 'Legacy receipt trust must be unique by operation.');
    bindings.set(id, expected);
  }
  return bindings;
}

function collectInventory(rows, trusted) {
  const groups = new Map();
  for (const { operationId, phase, envelope } of rows) {
    const { payload } = decodeReceiptEnvelope(envelope) ?? {};
    const trust = trusted.get(operationId);
    requireReceipt(trust && payload?.schema === receiptSchema && payload.operationId === operationId &&
      payload.phase === phase && receiptPhases.includes(phase), 'Receipt does not match a trusted storage slot.');
    if (!groups.has(operationId)) groups.set(operationId, { trust, phases: new Map() });
    const group = groups.get(operationId);
    requireReceipt(!group.phases.has(phase), 'Duplicate legacy receipt slot.');
    group.phases.set(phase, envelope);
  }
  return [...groups.values()].map(({ trust, phases }) => ({ trust,
    records: receiptPhases.filter(phase => phases.has(phase)).map(phase => phases.get(phase)) }));
}

/** Redacted, read-only qualification. The checkpoint is supplied by the fixture supervisor. */
export async function assessLegacyReceiptCutover({ pool, path, checkpoint, enrollments, trust }) {
  requireReceipt(Array.isArray(enrollments) && enrollments.length === 2, 'Expected two pinned fixture aliases.');
  const scopes = new Map(enrollments.map(enrollment => {
    const scope = qualifyCustodyScope(enrollment);
    return [scope.legacyTarget, scope];
  }));
  requireReceipt(scopes.size === enrollments.length, 'Expected distinct pinned fixture aliases.');
  let evidence;
  try {
    evidence = await exportLegacyCutoverEvidence(pool, path, checkpoint);
  } catch {
    return { schema, status: 'snapshot_unavailable', aliases: [...scopes.keys()].map(target => ({ target, status: 'held' })) };
  }

  return assessLegacyEvidence(scopes, evidence, trust);
}

export function assessLegacyEvidence(scopes, { claims, receipts }, trust) {
  const trusted = indexTrust(trust);
  let plan;
  try {
    plan = planPostgresCustodyImport(scopes, claims, collectInventory(receipts, trusted));
  } catch {
    plan = { unattributed: true, imports: [], blocked: new Set(scopes.keys()) };
  }
  const aliases = [...scopes.keys()].map(target => {
    const claimCount = claims.filter(claim => claim.target === target).length;
    const proven = plan.imports.filter(proof => proof.target === target);
    const verifiedOpenCount = proven.filter(proof => proof.state !== 'settled').length;
    const status = plan.unattributed ? 'unattributed' : plan.blocked.has(target) || verifiedOpenCount > 0 ? 'held' : 'accounted';
    return { target, status, claimCount, verifiedClaimCount: proven.length, verifiedOpenCount };
  });
  return { schema, status: 'assessed', aliases };
}
