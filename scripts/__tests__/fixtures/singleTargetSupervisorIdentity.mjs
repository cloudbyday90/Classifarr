/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, chownSync, lstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gatewayCustodyJson } from '../../lib/gatewayCustodyEncoding.mjs';
import { publisherHash } from '../../lib/releasePublisherRequest.mjs';
import { singleTargetGatewayExitSchema } from '../../lib/singleTargetCoordinatorAuthority.mjs';

export const supervisorUid = 21001;
export const coordinatorUid = 21002;
export const gatewayUid = 21003;
export const freshnessUid = 21004;
export const completionObserverUid = 21005;
export const custodyVerifierUid = 21006;
export const admissionReaderUid = 21007;
export const admissionSubmitterUid = 21008;
export const localForkOptions = { env: {}, execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'], timeout: 12_000 };

export function assertIdentity(uid, gid = uid) {
  assert.equal(process.getuid(), uid);
  assert.equal(process.getgid(), gid);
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
  return { observation, grantHash, grant: launch.grant, paths: launch.paths, publicKey: launch.publicKey,
    authorityPath: launch.authorityPath, registry: launch.registry };
}

export function assertJournalProtected({ keyPath, journalPath }) {
  assert.throws(() => readFileSync(keyPath), { code: 'EACCES' });
  assert.throws(() => openSync(journalPath, 'r+'), { code: 'EACCES' });
  assert.throws(() => writeFileSync(`${journalPath}.outside`, '', { flag: 'wx' }), { code: 'EACCES' });
}

export function assertReadOnlyCustody(...pairs) {
  for (const { queuePath, witnessPath } of pairs) {
    for (const path of [queuePath, witnessPath]) {
      assert.throws(() => openSync(path, 'r+'), { code: 'EACCES' });
    }
    assert.throws(() => writeFileSync(join(dirname(queuePath), 'outside'), '', { flag: 'wx' }), { code: 'EACCES' });
  }
}

export function assertFreshnessProtected(path) {
  assert.throws(() => openSync(path, 'r+'), { code: 'EACCES' });
  assert.throws(() => writeFileSync(join(dirname(path), 'outside'), '', { flag: 'wx' }), { code: 'EACCES' });
}

export async function receive(child, command) {
  const message = once(child, 'message');
  const exited = once(child, 'exit').then(() => assert.fail('The fixture process exited before reporting.'));
  if (command !== undefined) child.send(command);
  return (await Promise.race([message, exited]))[0];
}

export function startSupervisorActor(script, flags, uid, timeout = localForkOptions.timeout) {
  const child = fork(new URL(`./${script}`, import.meta.url), flags,
    { ...localForkOptions, uid, gid: uid, timeout });
  return { child, exited: once(child, 'close') };
}

export async function runSupervisorActor(script, flags, uid, input) {
  const { child, exited } = startSupervisorActor(script, flags, uid);
  const report = await receive(child, input);
  assert.deepEqual(await exited, [0, null]);
  return report;
}

export function supervisorDirectory(root, name, uid, gid, mode) {
  const path = join(root, name);
  mkdirSync(path);
  chmodSync(path, mode);
  chownSync(path, uid, gid);
  return path;
}

export function sealSupervisorLaunch(root, name, input, issued, registry) {
  const path = join(root, `${name}.json`);
  writeFileSync(path, JSON.stringify({ ...issued, paths: input.journal, publicKey: input.scope.exitObserverKey,
    authorityPath: input.paths.queuePath, registry }), { flag: 'wx', mode: 0o444 });
  return path;
}
