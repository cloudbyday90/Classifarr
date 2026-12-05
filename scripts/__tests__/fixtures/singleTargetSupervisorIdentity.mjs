/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { lstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { gatewayCustodyJson } from '../../lib/gatewayCustodyEncoding.mjs';
import { publisherHash } from '../../lib/releasePublisherRequest.mjs';
import { singleTargetGatewayExitSchema } from '../../lib/singleTargetCoordinatorAuthority.mjs';

export const supervisorUid = 21001;
export const coordinatorUid = 21002;
export const gatewayUid = 21003;
export const localForkOptions = { env: {}, execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'], timeout: 12_000 };

export function assertIdentity(uid) {
  assert.equal(process.getuid(), uid);
  assert.equal(process.getgid(), uid);
  const status = readFileSync('/proc/self/status', 'utf8');
  for (const capability of ['CapPrm', 'CapEff', 'CapAmb']) {
    assert.match(status, new RegExp(`^${capability}:\\s+0{16}$`, 'mu'));
  }
}

export function readSupervisorLaunch(path) {
  const file = lstatSync(path);
  assert.ok(file.isFile() && file.uid === 0 && (file.mode & 0o222) === 0 && file.size <= 8192,
    'Expected an immutable launch binding from the fixture bootstrap.');
  const launch = JSON.parse(readFileSync(path, 'utf8'));
  const observation = Buffer.from(launch.observation, 'base64');
  const parsed = JSON.parse(observation.toString('utf8'));
  const grantHash = publisherHash(gatewayCustodyJson(launch.grant));
  const { instance, generation } = launch.grant.configuration;
  assert.ok(parsed.schema === singleTargetGatewayExitSchema && parsed.grant === grantHash &&
    parsed.owner === instance && parsed.generation === generation && observation.equals(Buffer.from(gatewayCustodyJson(parsed))),
  'The exit observation differs from the launched grant.');
  return { observation, grantHash, paths: launch.paths, publicKey: launch.publicKey, authorityPath: launch.authorityPath };
}

export function assertJournalProtected({ keyPath, journalPath }) {
  assert.throws(() => readFileSync(keyPath), { code: 'EACCES' });
  assert.throws(() => openSync(journalPath, 'r+'), { code: 'EACCES' });
  assert.throws(() => writeFileSync(`${journalPath}.outside`, '', { flag: 'wx' }), { code: 'EACCES' });
}

export async function receive(child, command) {
  const message = once(child, 'message');
  const exited = once(child, 'exit').then(() => assert.fail('The fixture process exited before reporting.'));
  if (command !== undefined) child.send(command);
  return (await Promise.race([message, exited]))[0];
}
