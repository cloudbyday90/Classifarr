/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { initializeSupervisorExitJournal, saveSupervisorExitProof } from '../../lib/singleTargetSupervisorExitJournal.mjs';
import { assertIdentity, gatewayUid, localForkOptions, readSupervisorLaunch, receive, supervisorUid } from './singleTargetSupervisorIdentity.mjs';

function provision({ keyPath, journals }) {
  assertIdentity(supervisorUid);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
  for (const path of journals) initializeSupervisorExitJournal(path);
  return { publicKey: publicKey.export({ type: 'spki', format: 'pem' }) };
}

async function observe(launchPath) {
  let launch;
  try { launch = readSupervisorLaunch(launchPath); }
  catch { process.send({ status: 'launch_unavailable' }); return; }
  const { paths, publicKey, observation, authorityPath, grantHash } = launch;
  // Only the disposable bootstrap can nominate the fixed executable and its UID.
  const gateway = fork(new URL('./singleTargetSupervisorGatewayProcess.mjs', import.meta.url), [launchPath], {
    ...localForkOptions, uid: gatewayUid, gid: gatewayUid,
  });
  const gatewayClosed = once(gateway, 'close');
  process.setgroups([]);
  process.setgid(supervisorUid);
  process.setuid(supervisorUid);
  assertIdentity(supervisorUid);
  assert.throws(() => readFileSync(authorityPath), { code: 'EACCES' });

  const disconnected = once(process, 'disconnect');
  const ready = await receive(gateway);
  assert.equal(ready.grantHash, grantHash);
  const shutdown = once(process, 'message');
  process.send({ origin: ready.origin });
  const [action] = await Promise.race([shutdown, disconnected]);
  if (action === undefined) return;
  assert.equal(action, 'shutdown');
  gateway.send('shutdown');
  assert.deepEqual(await gatewayClosed, [0, null]);

  const key = createPrivateKey(readFileSync(paths.keyPath));
  assert.ok(createPublicKey(key).export({ type: 'spki', format: 'pem' }) === publicKey, 'The supervisor key differs from enrollment.');
  const signature = sign(null, observation, key);
  const durable = saveSupervisorExitProof(paths.journalPath, observation, publicKey, signature);
  assert.ok(durable.equals(signature), 'The saved proof differs from the observed exit.');
  process.send({ committed: true });
  await disconnected;
}

try {
  if (process.argv[2] === 'provision') {
    const [input] = await once(process, 'message');
    process.send(provision(input));
  } else if (process.argv[2] === 'observe') await observe(process.argv[3]);
  else assert.fail('Unexpected supervisor fixture role.');
} finally {
  if (process.connected) process.disconnect();
}
