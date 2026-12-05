/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';

export async function startGatewayExitObserver(fixture, { holdExitRecord = false } = {}) {
  const child = fork(new URL('./singleTargetGatewayExitObserverProcess.mjs', import.meta.url), [fixture.handoff], {
    env: {}, execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'], timeout: 60_000, windowsHide: true,
  });
  const exited = once(child, 'exit');
  const forwarded = Promise.withResolvers();
  const exitRecordPending = Promise.withResolvers();
  child.on('message', message => {
    if (message.indexForwarded === true) forwarded.resolve();
    if (message.exitRecordPending === true) exitRecordPending.resolve();
  });
  async function report() {
    const [message] = await Promise.race([once(child, 'message'), exited.then(() => assert.fail('The gateway observer exited before reporting.'))]);
    return message;
  }
  let stopping;
  function requestShutdown() {
    if (child.connected) child.send({ action: 'shutdown' }, () => {});
  }
  function stop() {
    stopping ??= (async () => {
      if (holdExitRecord) assert.ok(child.kill('SIGKILL'));
      else requestShutdown();
      assert.deepEqual(await exited, holdExitRecord ? [null, 'SIGKILL'] : [0, null]);
    })();
    return stopping;
  }
  fixture.onClose(stop);
  const { observerPublicKey } = await report();
  return {
    observerPublicKey, stop,
    async launch(authorityContext, grant, { holdReply = false } = {}) {
      const ready = report();
      child.send({ action: 'launch', authorityContext, grant, routeOptions: fixture.gatewayOptions,
        paths: fixture.paths, port: 0, holdReply, holdExitRecord }, () => {});
      return { ...await ready, forwarded: forwarded.promise };
    },
    async waitBeforeExitRecord() {
      assert.ok(holdExitRecord, 'The exit record barrier was not enabled.');
      requestShutdown();
      await Promise.race([exitRecordPending.promise, exited.then(() => assert.fail('The observer exited before the exit record barrier.'))]);
    },
  };
}
