/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { ChildProcess } from 'node:child_process';
import { createPublicKey, randomUUID, verify } from 'node:crypto';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { gatewayCustodyJson } from './gatewayCustodyEncoding.mjs';
import { openPublisherSqliteCustody } from './publisherSqliteCustody.mjs';
import { publisherHash } from './releasePublisherRequest.mjs';

export const singleTargetCoordinatorGrantSchema = 'classifarr.local-coordinator-grant.v1';
export const singleTargetGatewayExitSchema = 'classifarr.local-gateway-clean-exit.v2';
const schema = `
  CREATE TABLE gateway_authority (id INTEGER PRIMARY KEY CHECK (id = 1), generation INTEGER NOT NULL,
    owner TEXT, grant_hash TEXT, CHECK ((owner IS NULL) = (grant_hash IS NULL))) STRICT;
  CREATE TABLE gateway_exit_observations (generation INTEGER PRIMARY KEY,
    signature BLOB CHECK (signature IS NULL OR length(signature) = 64)) STRICT;
  INSERT INTO gateway_authority VALUES (1, 0, NULL, NULL);
`;
const digest = value => publisherHash(gatewayCustodyJson(value));

function exitObserverKey(pem) {
  requireReceipt(typeof pem === 'string' && pem.length <= 128, 'Expected an Ed25519 observer public key.');
  const key = createPublicKey(pem);
  requireReceipt(key.asymmetricKeyType === 'ed25519' && key.export({ type: 'spki', format: 'pem' }) === pem,
    'Expected an Ed25519 observer public key.');
  return key;
}

function observationBytes(witness, row) {
  return Buffer.from(gatewayCustodyJson({ schema: singleTargetGatewayExitSchema,
    authority: witness.lineage, enrollment: witness.config, generation: row.generation,
    owner: row.owner, grant: row.grant_hash }));
}

/** Independent custody for one enrolled gateway target. Only setup initializes it. */
export function openSingleTargetCoordinatorAuthority({ queuePath, witnessPath, scope, initialize = false, readOnly = false }) {
  const observerKey = scope.exitObserverKey === undefined ? null : exitObserverKey(scope.exitObserverKey);
  const { db, transaction, record, close } = openPublisherSqliteCustody({ queuePath, witnessPath, initialize, schema, readOnly,
    fingerprint: digest({ schema: 'classifarr.local-coordinator-authority.v2', scope }) });
  const issued = new WeakMap();
  function current() {
    const row = db.prepare('SELECT generation, owner, grant_hash FROM gateway_authority WHERE id = 1').get();
    requireReceipt(row && Number.isSafeInteger(row.generation) && row.generation >= 0, 'The coordinator generation is unavailable.');
    return row;
  }
  function matches(row, grant) {
    return grant?.schema === singleTargetCoordinatorGrantSchema && row.owner !== null && row.owner === grant.configuration?.instance &&
      row.generation === grant.configuration.generation && row.grant_hash === digest(grant);
  }

  function reserve(checkpoint, observerPublicKey) {
    const observed = observerPublicKey !== undefined;
    requireReceipt(!observed || observerPublicKey === scope.exitObserverKey, 'The observer differs from enrollment.');
    return transaction(witness => {
      const saved = current();
      if (saved.owner !== null) return null;
      requireReceipt(checkpoint.registry === scope.registry && checkpoint.lineage === scope.lineage &&
        checkpoint.config === scope.enrollment, 'The coordinator checkpoint differs from enrollment.');
      const generation = saved.generation + 1;
      requireReceipt(Number.isSafeInteger(generation), 'The coordinator generation is exhausted.');
      const instance = randomUUID();
      const configuration = Object.freeze({ registry: scope.registry, route: scope.route, generation, instance });
      const grant = Object.freeze({ schema: singleTargetCoordinatorGrantSchema, configuration, checkpoint, files: scope.files });
      const hash = digest(grant);
      db.prepare('UPDATE gateway_authority SET generation = ?, owner = ?, grant_hash = ? WHERE id = 1').run(generation, instance, hash);
      if (observed) {
        db.prepare('INSERT INTO gateway_exit_observations (generation) VALUES (?)').run(generation);
        record(witness, { gatewayReserved: generation, grant: hash, observer: publisherHash(observerPublicKey) });
      } else {
        record(witness, { gatewayReserved: generation, grant: hash });
        issued.set(grant, { child: null, exited: false });
      }
      return grant;
    });
  }

  function exitObservation(generation) {
    return db.prepare('SELECT signature FROM gateway_exit_observations WHERE generation = ?').get(generation);
  }

  function exitObservationBytes(grant, observerPublicKey) {
    return transaction(witness => {
      const row = current();
      const saved = exitObservation(row.generation);
      requireReceipt(matches(row, grant) && saved && observerKey && scope.exitObserverKey === observerPublicKey,
        'No enrolled observer for this gateway.');
      return observationBytes(witness, row);
    }, { write: false });
  }

  function recordGatewayExit(grant, signature) {
    requireReceipt(Buffer.isBuffer(signature) && signature.length === 64, 'Invalid gateway exit signature.');
    transaction(witness => {
      const row = current();
      requireReceipt(matches(row, grant), 'The observed gateway differs from the current owner.');
      const saved = exitObservation(row.generation);
      requireReceipt(saved && observerKey && verify(null, observationBytes(witness, row), observerKey, signature),
        'Invalid gateway exit signature.');
      if (saved.signature !== null) return;
      db.prepare('UPDATE gateway_exit_observations SET signature = ? WHERE generation = ?').run(signature, row.generation);
      record(witness, { gatewayExitObserved: row.generation, signature: publisherHash(signature) });
    });
  }

  function retireObserved(grant) {
    return transaction(witness => {
      const row = current();
      if (row.owner === null || (grant !== undefined && !matches(row, grant))) return false;
      const saved = exitObservation(row.generation);
      if (!saved?.signature) return false;
      requireReceipt(observerKey && verify(null, observationBytes(witness, row), observerKey, saved.signature),
        'Invalid saved gateway exit signature.');
      db.exec('UPDATE gateway_authority SET owner = NULL, grant_hash = NULL WHERE id = 1');
      record(witness, { gatewayRetired: row.generation, signature: publisherHash(saved.signature) });
      return true;
    });
  }

  function observeGateway(grant, child) {
    const observation = issued.get(grant);
    requireReceipt(observation && observation.child === null && child instanceof ChildProcess && child.connected,
      'The issuing coordinator must observe the exact gateway.');
    observation.child = child;
    child.once('exit', (code, signal) => { observation.exited = code === 0 && signal === null; });
  }

  function retire(grant) {
    requireReceipt(issued.get(grant)?.exited, 'The issuing coordinator has no verified gateway exit.');
    transaction(witness => {
      requireReceipt(matches(current(), grant), 'The exiting gateway differs from the current owner.');
      db.exec('UPDATE gateway_authority SET owner = NULL, grant_hash = NULL WHERE id = 1');
      record(witness, { gatewayRetired: grant.configuration.generation });
    });
    issued.delete(grant);
  }

  return { reserve, observeGateway, retire, exitObservationBytes, recordGatewayExit, retireObserved, close,
    authorizes: grant => transaction(() => matches(current(), grant), { write: false }),
    status: () => transaction(() => {
      const { generation, owner } = current();
      return { generation, outstanding: owner !== null };
    }, { write: false }),
  };
}
