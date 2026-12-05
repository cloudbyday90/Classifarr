/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { initializeSupervisorExitJournal, saveSupervisorExitProof } from '../../lib/singleTargetSupervisorExitJournal.mjs';
import { startReplacementGateway } from './singleTargetReplacementGateway.mjs';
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
  const { paths, publicKey, observation, authorityPath, grantHash, registry, grant } = launch;
  const disconnected = once(process, 'disconnect');
  let gatewayClosed;
  function observeChild(child) {
    gatewayClosed = once(child, 'close');
    process.setgroups([]);
    process.setgid(supervisorUid);
    process.setuid(supervisorUid);
    assertIdentity(supervisorUid);
    assert.throws(() => readFileSync(authorityPath), { code: 'EACCES' });
  }
  let gateway;
  if (registry) {
    const [{ upstreamAuthorization }] = await once(process, 'message');
    assert.ok(/^Basic [A-Za-z0-9+/=]{20,100}$/u.test(upstreamAuthorization), 'The fixture registry login is unavailable.');
    const { handoff, route, publisherPaths, authorityContext, port, holdReply } = registry;
    gateway = await startReplacementGateway({ handoff, onClose() {} }, {
      configuration: grant.configuration, grant, routeOptions: { ...route, upstreamAuthorization },
      paths: publisherPaths, authorityContext, port, holdReply,
    }, { observe: observeChild, authorityMode: 'supervised-registry', identity: { uid: gatewayUid, gid: gatewayUid }, launchPath });
    if (holdReply) void gateway.forwarded.then(() => {
      if (process.connected) process.send({ indexForwarded: true });
    });
    if (registry.aliasBarrier) void gateway.aliasBarrierReady.then(() => {
      if (process.connected) process.send({ aliasBarrierReady: true });
    });
  } else {
    // Only the disposable bootstrap can nominate the fixed executable and its UID.
    const child = fork(new URL('./singleTargetSupervisorGatewayProcess.mjs', import.meta.url), [launchPath], {
      ...localForkOptions, uid: gatewayUid, gid: gatewayUid,
    });
    observeChild(child);
    const ready = await receive(child);
    assert.equal(ready.grantHash, grantHash);
    gateway = { origin: ready.origin, stop() { if (child.connected) child.send('shutdown'); } };
  }
  const nextCommand = () => Promise.race([once(process, 'message'), disconnected]);
  let command = nextCommand();
  const { origin, status, reader, writer } = gateway;
  process.send(registry ? { origin, status, reader, writer } : { origin });
  let [action] = await command;
  if (action === 'release-alias-barrier' && registry?.aliasBarrier) {
    const { aliasBarrierReleased, replacementWriter } = await gateway.releaseAliasBarrier();
    if (registry.aliasBarrier === 'rotate-writer') {
      assert.ok(typeof replacementWriter === 'string' && /^Bearer [A-Za-z0-9_-]{43}$/u.test(replacementWriter),
        'The gateway did not rotate its writer.');
    } else assert.equal(replacementWriter, undefined, 'The writer should remain current when the barrier is released.');
    command = nextCommand();
    if (process.connected) process.send({ aliasBarrierReleased, replacementWriter });
    [action] = await command;
  }
  if (action === undefined) return;
  assert.equal(action, 'shutdown');
  await gateway.stop();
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
