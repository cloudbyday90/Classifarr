/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { gatewayCustodyFiles, gatewayRouteFingerprint } from './singleTargetGatewayAdmission.mjs';
import { receive } from './singleTargetSupervisorIdentity.mjs';

export async function startReplacementGateway({ onClose, handoff }, inputs,
  { observe, authorityMode = 'replacement-rehearsal', identity, launchPath } = {}) {
  const args = launchPath === undefined ? [handoff, authorityMode] : [handoff, authorityMode, launchPath];
  const child = fork(new URL('./singleTargetReplacementGatewayProcess.mjs', import.meta.url), args, {
    uid: identity?.uid, gid: identity?.gid, env: {}, execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    timeout: 40_000, windowsHide: true,
  });
  const exited = once(child, 'exit');
  const forwarded = Promise.withResolvers();
  const dispatching = Promise.withResolvers();
  const writerRotationReady = Promise.withResolvers();
  child.on('message', message => {
    if (message.indexForwarded === true) forwarded.resolve();
    if (message.dispatching === true) dispatching.resolve();
    if (message.writerRotationReady === true) writerRotationReady.resolve();
  });
  let stopping;
  function stop() {
    stopping ??= (async () => {
      if (child.connected) child.send({ action: 'shutdown' }, () => {});
      assert.deepEqual(await exited, [0, null]);
    })();
    return stopping;
  }
  onClose(stop);
  const ready = once(child, 'message');
  try {
    observe?.(child);
    child.send(inputs, () => {});
    const [result] = await Promise.race([ready, exited.then(() => assert.fail('The gateway exited before binding.'))]);
    return { ...result, pid: child.pid, stop, forwarded: forwarded.promise, dispatching: dispatching.promise,
      writerRotationReady: writerRotationReady.promise,
      async rotateWriterAndResume() {
        const { replacementWriter } = await receive(child, { action: 'rotate-writer-and-resume' });
        assert.ok(typeof replacementWriter === 'string' && /^Bearer [A-Za-z0-9_-]{43}$/u.test(replacementWriter),
          'The gateway did not rotate its writer.');
        return replacementWriter;
      },
      releaseDispatch() { if (child.connected) child.send({ action: 'release-dispatch' }, () => {}); } };
  } catch (error) {
    await stop().catch(() => {});
    throw error;
  }
}

/** Trusted coordinator survives the disposable gateway lifetimes. */
export function createGatewayReplacementRehearsal(fixture) {
  const files = gatewayCustodyFiles(fixture.paths);
  let running;
  let generation = 0;
  let port = 0;
  let replacing = false;
  return {
    async replace({ configuration, paths = fixture.paths, holdReply = false } = {}) {
      assert.ok(!replacing, 'A gateway replacement is already in progress.');
      replacing = true;
      try {
        await running?.stop();
        const checkpoint = fixture.store.inspectRegistryCustody(fixture.source.wire(5));
        const current = Object.freeze({ registry: checkpoint.registry, route: gatewayRouteFingerprint(fixture.gatewayOptions),
          instance: randomUUID(), generation: ++generation });
        const grant = { configuration: current, checkpoint, files };
        running = await startReplacementGateway(fixture, { configuration: configuration ?? current, grant, paths, port, holdReply,
          routeOptions: fixture.gatewayOptions });
        const actualPort = Number(new URL(running.origin).port);
        assert.ok(port === 0 || port === actualPort, 'The gateway replaced a different listener.');
        port = actualPort;
        return { ...running, configuration: current };
      } finally { replacing = false; }
    },
  };
}
