/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { completionObserverUid, freshnessUid, gatewayUid, localForkOptions, receive, supervisorDirectory } from './singleTargetSupervisorIdentity.mjs';

const script = new URL('./singleTargetCustodyCompletionProcess.mjs', import.meta.url);

function start(action, launch) {
  const uid = action === 'observe' || action === 'provision' ? completionObserverUid : freshnessUid;
  const child = fork(script, launch ? [action, launch] : [action], { ...localForkOptions, uid, gid: gatewayUid });
  return { child, exited: once(child, 'close') };
}

export async function prepareCustodyCompletion({ root, freshness, otherCheckpoint, otherPublicKey, requests, promotionWire, files }) {
  const keyPath = join(supervisorDirectory('/completion', 'private', completionObserverUid, gatewayUid, 0o700), 'observer.pem');
  const journalPath = join(supervisorDirectory('/completion', 'journal', completionObserverUid, gatewayUid, 0o2750), 'receipt.sqlite');
  const provision = start('provision');
  const { publicKey } = await receive(provision.child, { keyPath, journalPath });
  assert.deepEqual(await provision.exited, [0, null]);
  function seal(name, checkpoint, observerKey = publicKey) {
    const launch = join(root, `${name}.json`);
    writeFileSync(launch, JSON.stringify({ keyPath, journalPath, publicKey: observerKey, freshness: checkpoint,
      files, requests, promotionWire }), { flag: 'wx', mode: 0o444 });
    return launch;
  }
  const launch = seal('completion', freshness);
  const otherLaunch = seal('other-completion', otherCheckpoint);
  const wrongObserverLaunch = seal('completion-wrong-observer', freshness, otherPublicKey);
  const observer = start('observe', launch);
  assert.deepEqual(await receive(observer.child), { observing: true });

  async function recover(launchPath) {
    const controller = start('recover', launchPath);
    const result = await receive(controller.child);
    assert.deepEqual(await controller.exited, [0, null]);
    return result;
  }

  async function beforeFinalize() {
    const controller = start('pause', launch);
    assert.deepEqual(await receive(controller.child), { atFinalizeBarrier: true });
    return controller;
  }

  return {
    async save() {
      assert.deepEqual(await receive(observer.child, 'committed'), { saved: true });
      assert.deepEqual(await observer.exited, [0, null]);
    },
    async killController() {
      const controller = await beforeFinalize();
      assert.ok(controller.child.kill('SIGKILL'));
      assert.deepEqual(await controller.exited, [null, 'SIGKILL']);
    },
    async raceRecovery() {
      const controllers = await Promise.all([beforeFinalize(), beforeFinalize()]);
      return Promise.all(controllers.map(async ({ child, exited }) => {
        const result = await receive(child, 'finalize');
        assert.deepEqual(await exited, [0, null]);
        return result;
      }));
    },
    recover: () => recover(launch),
    recoverOtherCheckpoint: () => recover(otherLaunch),
    recoverWithWrongObserver: () => recover(wrongObserverLaunch),
  };
}
