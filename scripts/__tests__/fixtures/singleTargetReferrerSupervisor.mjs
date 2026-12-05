/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { superviseLocalReferrerWrite } from '../../lib/singleTargetReferrerDrain.mjs';

export function writeReferrerWorkerInput({ directory, paths, enrollments }, source) {
  const { root, sourceProof, sourceKey, staged } = source.layout;
  const spki = key => key.export({ type: 'spki', format: 'pem' });
  const wire = source.wire(5);
  const handoff = join(directory, `${source.index.tag}-${source.layout.sourceProof.digest.slice(7, 19)}-worker.json`);
  writeFileSync(handoff, JSON.stringify({ paths, name: source.name, build: source.approvals[5].build,
    layout: { root, sourceProof, staged, sourceKey: spki(sourceKey) }, wire: wire.toString('base64'),
    enrollments: enrollments.map(({ publicKey, approvals }) => ({ publicKey: spki(publicKey), approvals })),
  }));
  return handoff;
}

export function startReferrerWorker(harness, source, { beforeWrite } = {}) {
  const { store } = harness;
  const { id } = store.admit(source.wire(5));
  const direct = source.observer();
  const transport = { ...direct, async put(reference, artifact) {
    await beforeWrite?.();
    await source.transport.put(reference, artifact);
  } };
  return startPreparedReferrerWorker({ handoff: writeReferrerWorkerInput(harness, source), store, id, transport });
}

export function startPreparedReferrerWorker({ handoff, store, id, transport }) {
  const child = fork(new URL('./singleTargetReferrerWorker.mjs', import.meta.url), [handoff], {
    env: {}, execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'], timeout: 15_000, windowsHide: true,
  });
  const closed = once(child, 'close');
  const broker = superviseLocalReferrerWrite({ child, store, id, registry: transport });
  let result;
  child.on('message', async message => {
    try {
      if (message.type === 'result') result = message.result;
      if (message.type === 'read' || message.type === 'referrers') {
        const { mode, bytes } = message.type === 'read'
          ? { bytes: await transport.read(message.reference) } : await transport.referrers(message.subject);
        if (child.connected) child.send({ type: 'read-result', mode, bytes: bytes?.toString('base64') ?? null }, () => {});
      }
    } catch {
      if (child.connected) child.send({ type: 'read-unavailable' }, () => {});
    }
  });
  child.send({ type: 'start' });
  return { child, closed,
    async result() {
      assert.deepEqual(await closed, [0, null]);
      await broker.finished;
      assert.ok(result, 'The worker did not return a status.');
      return result;
    },
  };
}
