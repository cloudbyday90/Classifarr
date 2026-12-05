/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createPublicKey } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { openSingleTargetPublisherStore } from '../../lib/singleTargetPublisherStore.mjs';
import { startSingleTargetCredentialGateway } from './singleTargetCredentialGateway.mjs';
import { assessGatewayAdmission, gatewayCustodyFiles, gatewayRouteFingerprint } from './singleTargetGatewayAdmission.mjs';

const [{ configuration, grant, routeOptions, paths, port, holdReply }] = await once(process, 'message');
const input = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const enrollments = input.enrollments.map(entry => ({ ...entry, publicKey: createPublicKey(entry.publicKey) }));
const wire = Buffer.from(input.wire, 'base64');
let store;
let gateway;
let active = true;
const pendingReply = Promise.withResolvers();

try {
  const admission = assessGatewayAdmission({ configuration, grant, route: gatewayRouteFingerprint(routeOptions),
    custodyFiles: () => gatewayCustodyFiles(paths),
    inspect() {
      store ??= openSingleTargetPublisherStore({ queuePath: paths.queuePath, witnessPath: paths.witnessPath, enrollments });
      return store.inspectRegistryCustody(wire);
    },
  });
  const afterIndexPut = holdReply ? () => {
    if (process.connected) process.send({ indexForwarded: true }, () => {});
    return pendingReply.promise;
  } : undefined;
  gateway = await startSingleTargetCredentialGateway({ ...routeOptions, port,
    afterIndexPut, admits: (method, path, dispatch) => active && admission.admits(method, path, dispatch) });
  const stopped = once(process, 'message');
  const disconnected = once(process, 'disconnect');
  process.send({ origin: gateway.origin, writer: gateway.writer, reader: gateway.reader, status: admission.status });
  await Promise.race([stopped, disconnected]);
} finally {
  active = false;
  pendingReply.resolve(false);
  await gateway?.close();
  store?.close();
  if (process.connected) process.disconnect();
}
