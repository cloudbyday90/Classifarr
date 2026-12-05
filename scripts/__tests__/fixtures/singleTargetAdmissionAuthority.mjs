/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { gatewayCustodyJson } from '../../lib/gatewayCustodyEncoding.mjs';
import { publisherHash } from '../../lib/releasePublisherRequest.mjs';

export function pinAliasAdmission({ authority, previousHead, verifier, wire }) {
  const request = verifier.verify(wire);
  assert.equal(request.request.operation, 'promote-alias');
  const scope = { authority, registry: request.registry, enrollment: verifier.fingerprint, previous_head: previousHead };
  const job = { job_id: request.id, effect_id: request.effect };
  const transition_id = publisherHash(gatewayCustodyJson({ schema: 'classifarr.local-admission-transition.v1',
    ...scope, ...job, request: publisherHash(wire) }));
  const resulting_head = publisherHash(gatewayCustodyJson({ schema: 'classifarr.local-admission-head.v1', transition_id }));
  return { scope, job, wire: Buffer.from(wire), transition_id, resulting_head };
}

export async function enrollAliasAdmission(admin, pin) {
  const { scope, job, wire, transition_id, resulting_head } = pin;
  await admin.query(`INSERT INTO oci_admission.binding
    (authority, registry, enrollment, previous_head, job_id, effect_id, wire, transition_id, resulting_head)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
  [scope.authority, scope.registry, scope.enrollment, scope.previous_head, job.job_id, job.effect_id, wire, transition_id, resulting_head]);
}

export async function submitAliasAdmission(client, authority, previousHead, wire) {
  const { rows: [row] } = await client.query('SELECT oci_admission.admit($1, $2, $3) AS transition_id', [authority, previousHead, wire]);
  return row.transition_id;
}

export function expectedAliasAdmission(pin) {
  return { sequence: 1, head: pin.resulting_head, transition_id: pin.transition_id, ...pin.job, wire: Buffer.from(pin.wire) };
}

export async function readAliasAdmission(reader, pin) {
  const { rows: [row] } = await reader.query('SELECT * FROM oci_admission.projection WHERE authority = $1', [pin.scope.authority]);
  assert.ok(row && Object.entries(pin.scope).every(([field, value]) => row[field] === value),
    'The admission authority scope is unavailable.');
  if (row.sequence === 0) {
    assert.ok(row.head === pin.scope.previous_head && [row.transition_id, row.job_id, row.effect_id, row.wire].every(value => value === null),
      'The authority baseline is inconsistent.');
    return null;
  }
  assert.ok(row.sequence === 1 && row.head === pin.resulting_head && row.transition_id === pin.transition_id &&
    row.job_id === pin.job.job_id && row.effect_id === pin.job.effect_id && row.wire instanceof Uint8Array && pin.wire.equals(row.wire),
  'The committed admission differs from enrollment.');
  return expectedAliasAdmission(pin);
}
