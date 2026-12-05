/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, chownSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { coordinatorUid, localForkOptions, receive, supervisorUid } from './singleTargetSupervisorIdentity.mjs';

function startActor(script, flags, uid) {
  const child = fork(new URL(`./${script}`, import.meta.url), flags,
    uid === undefined ? localForkOptions : { ...localForkOptions, uid, gid: uid });
  return { child, exited: once(child, 'close') };
}

async function runActor(script, flags, uid, input) {
  const { child, exited } = startActor(script, flags, uid);
  const report = await receive(child, input);
  assert.deepEqual(await exited, [0, null]);
  return report;
}

function directory(root, name, uid, gid, mode) {
  const path = join(root, name);
  mkdirSync(path);
  chmodSync(path, mode);
  chownSync(path, uid, gid);
  return path;
}

function authorityInput(root, name, publicKey, journal) {
  const path = directory(root, name, coordinatorUid, coordinatorUid, 0o700);
  const paths = { queuePath: join(path, 'authority.sqlite'), witnessPath: join(path, 'witness.sqlite') };
  const scope = { registry: 'loopback-supervisor-fixture', lineage: 'fixture-lineage', enrollment: 'fixture-enrollment',
    route: 'fixture-route', files: [], exitObserverKey: publicKey };
  const checkpoint = { registry: scope.registry, lineage: scope.lineage, config: scope.enrollment };
  return { journal, paths, scope, checkpoint };
}

function coordinate(input, extra) {
  return runActor('singleTargetSupervisorCoordinatorProcess.mjs', [], coordinatorUid, { ...input, ...extra });
}

function sealLaunch(root, name, input, issued) {
  const path = join(root, `${name}.json`);
  writeFileSync(path, JSON.stringify({ ...issued, paths: input.journal, publicKey: input.scope.exitObserverKey,
    authorityPath: input.paths.queuePath }), { flag: 'wx', mode: 0o444 });
  return path;
}

async function startSupervisor(launchPath) {
  const { child, exited } = startActor('singleTargetSupervisorExitProcess.mjs', ['observe', launchPath]);
  const { origin } = await receive(child);
  assert.equal((await fetch(origin, { signal: AbortSignal.timeout(2000) })).status, 204);
  return async function commitAndLoseHandoff() {
    assert.deepEqual(await receive(child, 'shutdown'), { committed: true });
    await assert.rejects(fetch(origin, { signal: AbortSignal.timeout(2000) }), error => error.cause?.code === 'ECONNREFUSED');
    assert.ok(child.kill('SIGKILL'));
    assert.deepEqual(await exited, [null, 'SIGKILL']);
  };
}

test('separate Linux identities retain exact exit evidence through an interrupted handoff', async () => {
  assert.equal(process.platform, 'linux');
  assert.equal(process.getuid(), 0);
  process.setgroups([]);
  const root = mkdtempSync('/work/exit-journal-');
  chmodSync(root, 0o755);
  const privateDir = directory(root, 'supervisor-key', supervisorUid, supervisorUid, 0o700);
  const journalDir = directory(root, 'supervisor-journal', supervisorUid, coordinatorUid, 0o2750);
  const keyPath = join(privateDir, 'observer.pem');
  const journalPath = join(journalDir, 'original.sqlite');
  const otherPath = join(journalDir, 'other.sqlite');
  const emptyPath = join(journalDir, 'empty.sqlite');
  const { publicKey } = await runActor('singleTargetSupervisorExitProcess.mjs', ['provision'], supervisorUid,
    { keyPath, journals: [journalPath, otherPath, emptyPath] });

  const original = authorityInput(root, 'original', publicKey, { keyPath, journalPath });
  const other = authorityInput(root, 'other', publicKey, { keyPath, journalPath: otherPath });
  const issued = await coordinate(original, { initialize: true });
  const different = await coordinate(other, { initialize: true });
  const held = { generation: 1, outstanding: true };

  const swapped = sealLaunch(root, 'swapped', original, { ...issued, observation: different.observation });
  assert.deepEqual(await runActor('singleTargetSupervisorExitProcess.mjs', ['observe', swapped]), { status: 'launch_unavailable' });
  const commitOriginal = await startSupervisor(sealLaunch(root, 'original', original, issued));
  const recover = evidence => coordinate(original, { grant: issued.grant, evidence });
  assert.deepEqual(await recover(journalPath), held);
  const commitOther = await startSupervisor(sealLaunch(root, 'other', other, different));
  await commitOther();
  await commitOriginal();
  for (const evidence of [join(journalDir, 'missing.sqlite'), emptyPath, otherPath]) {
    assert.deepEqual(await recover(evidence), held);
  }
  const contenders = await Promise.all([recover(journalPath), recover(journalPath)]);
  assert.deepEqual(contenders.filter(result => result.reserved), [{ generation: 2, reserved: true }]);
  assert.ok(contenders.every(result => result.generation === 1 || result.generation === 2));
  assert.deepEqual(await recover(journalPath), { generation: 2, outstanding: true });
});
