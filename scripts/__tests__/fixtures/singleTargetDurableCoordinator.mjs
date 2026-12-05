/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { openSingleTargetCoordinatorAuthority } from '../../lib/singleTargetCoordinatorAuthority.mjs';
import { gatewayCustodyFiles, gatewayRouteFingerprint } from './singleTargetGatewayAdmission.mjs';

export function prepareDurableCoordinatorRehearsal(fixture, exitObserverKey) {
  const checkpoint = fixture.store.inspectRegistryCustody(fixture.source.wire(5));
  const scope = { registry: checkpoint.registry, lineage: checkpoint.lineage, enrollment: checkpoint.config,
    route: gatewayRouteFingerprint(fixture.gatewayOptions), files: gatewayCustodyFiles(fixture.paths) };
  if (exitObserverKey !== undefined) scope.exitObserverKey = exitObserverKey;
  const paths = { queuePath: join(fixture.directory, 'authority.sqlite'), witnessPath: join(fixture.directory, 'authority-witness.sqlite') };
  openSingleTargetCoordinatorAuthority({ ...paths, scope, initialize: true }).close();
  const authorityContext = { paths, scope, files: gatewayCustodyFiles(paths) };

  async function start({ port = 0, holdReply = false, holdDispatch, replayGrant, omitAuthorityContext = false,
    observerPublicKey, recoverObserved = false } = {}) {
    const child = fork(new URL('./singleTargetDurableCoordinatorProcess.mjs', import.meta.url), [fixture.handoff], {
      env: {}, execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'], timeout: 45_000, windowsHide: true,
    });
    const exited = once(child, 'exit');
    const forwarded = Promise.withResolvers();
    const dispatching = Promise.withResolvers();
    child.on('message', message => {
      if (message.indexForwarded === true) forwarded.resolve();
      if (message.dispatching === true) dispatching.resolve();
    });
    let stopping;
    function stop({ crash = false } = {}) {
      stopping ??= (async () => {
        if (crash) assert.ok(child.kill('SIGKILL'));
        else if (child.connected) child.send({ action: 'shutdown' }, () => {});
        assert.deepEqual(await exited, crash ? [null, 'SIGKILL'] : [0, null]);
      })();
      return stopping;
    }
    fixture.onClose(() => stop());
    const ready = once(child, 'message');
    child.send({ authorityContext, routeOptions: fixture.gatewayOptions, port, holdReply, holdDispatch, replayGrant,
      omitAuthorityContext, observerPublicKey, recoverObserved }, () => {});
    const [result] = await Promise.race([ready, exited.then(() => assert.fail('The coordinator exited before reporting.'))]);
    return { ...result, coordinatorPid: child.pid, stop, forwarded: forwarded.promise, dispatching: dispatching.promise,
      releaseDispatch() { if (child.connected) child.send({ action: 'release-dispatch' }, () => {}); } };
  }

  return { start, authorityContext };
}
