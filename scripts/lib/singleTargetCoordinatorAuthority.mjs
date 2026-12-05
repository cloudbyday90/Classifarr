/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { canonicalV2 } from './classifarrReleaseReceiptV2Contract.mjs';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { openPublisherSqliteCustody } from './publisherSqliteCustody.mjs';
import { publisherHash } from './releasePublisherRequest.mjs';

export const singleTargetCoordinatorGrantSchema = 'classifarr.local-coordinator-grant.v1';
const schema = `
  CREATE TABLE gateway_authority (id INTEGER PRIMARY KEY CHECK (id = 1), generation INTEGER NOT NULL,
    owner TEXT, grant_hash TEXT, CHECK ((owner IS NULL) = (grant_hash IS NULL))) STRICT;
  INSERT INTO gateway_authority VALUES (1, 0, NULL, NULL);
`;
const digest = value => publisherHash(canonicalV2(value));

/** Independent custody for one enrolled gateway target. Only setup initializes it. */
export function openSingleTargetCoordinatorAuthority({ queuePath, witnessPath, scope, initialize = false }) {
  const { db, transaction, record, close } = openPublisherSqliteCustody({ queuePath, witnessPath, initialize, schema,
    fingerprint: digest({ schema: 'classifarr.local-coordinator-authority.v1', scope }) });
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

  function reserve(checkpoint) {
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
      record(witness, { gatewayReserved: generation, grant: hash });
      issued.set(grant, { child: null, exited: false });
      return grant;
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

  return { reserve, observeGateway, retire, close,
    authorizes: grant => transaction(() => matches(current(), grant), { write: false }),
    status: () => transaction(() => {
      const { generation, owner } = current();
      return { generation, outstanding: owner !== null };
    }, { write: false }),
  };
}
