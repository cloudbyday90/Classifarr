/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';

export async function startReferrerIdentity(onClose, handoff, { origin, authorization }) {
  const child = fork(new URL('./singleTargetRegistryIdentityProcess.mjs', import.meta.url), [handoff], {
    env: {}, execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'], timeout: 25_000, windowsHide: true,
  });
  const exited = once(child, 'exit');
  const pending = new Map();
  let sequence = 0;
  onClose(async () => {
    if (child.connected) child.send({ action: 'shutdown' }, () => {});
    assert.deepEqual(await exited, [0, null]);
  });
  const ready = once(child, 'message');
  child.send({ origin, authorization });
  const [announcement] = await Promise.race([ready, exited.then(() => assert.fail('The fixture identity exited before readiness.'))]);
  assert.deepEqual(announcement, { ready: true });

  child.on('message', report => pending.get(report.sequence)?.resolve(report));
  child.once('exit', () => {
    for (const call of pending.values()) call.reject(new Error('The fixture identity exited during its action.'));
  });
  return async function invoke(action, fields) {
    assert.ok(child.connected, 'The original fixture identity must still be connected.');
    const id = ++sequence;
    const call = Promise.withResolvers();
    pending.set(id, call);
    child.send({ action, sequence: id, ...fields }, error => { if (error) call.reject(error); });
    try {
      const report = await call.promise;
      assert.equal(report.failed, undefined, `The fixture identity failed its ${action} action.`);
      return report.result;
    } finally { pending.delete(id); }
  };
}
