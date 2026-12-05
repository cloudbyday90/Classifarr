/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';

export async function startGatewayExitObserver(fixture) {
  const child = fork(new URL('./singleTargetGatewayExitObserverProcess.mjs', import.meta.url), [fixture.handoff], {
    env: {}, execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'], timeout: 60_000, windowsHide: true,
  });
  const exited = once(child, 'exit');
  const forwarded = Promise.withResolvers();
  child.on('message', message => { if (message.indexForwarded === true) forwarded.resolve(); });
  async function report() {
    const [message] = await Promise.race([once(child, 'message'), exited.then(() => assert.fail('The gateway observer exited before reporting.'))]);
    return message;
  }
  let stopping;
  function stop() {
    stopping ??= (async () => {
      if (child.connected) child.send({ action: 'shutdown' }, () => {});
      assert.deepEqual(await exited, [0, null]);
    })();
    return stopping;
  }
  fixture.onClose(stop);
  const { observerPublicKey } = await report();
  return { observerPublicKey, stop, async launch(authorityContext, grant, { holdReply = false } = {}) {
    const ready = report();
    child.send({ action: 'launch', authorityContext, grant, routeOptions: fixture.gatewayOptions,
      paths: fixture.paths, port: 0, holdReply }, () => {});
    return { ...await ready, forwarded: forwarded.promise };
  } };
}
