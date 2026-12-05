/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createPublicKey } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createSingleTargetPublisher, singleTargetStageKey } from '../../lib/singleTargetPublisher.mjs';
import { openSingleTargetPublisherStore } from '../../lib/singleTargetPublisherStore.mjs';
import { openPublisherFixtureStage } from './singleTargetPublisherScenario.mjs';

const disconnected = new AbortController();
process.once('disconnect', () => disconnected.abort());

async function exchange(message) {
  const reply = once(process, 'message', { signal: disconnected.signal });
  if (process.connected) process.send(message, error => { if (error) disconnected.abort(); });
  const [result] = await reply;
  if (result.type !== 'read-result') throw new Error('The supervised registry reply was lost.');
  return { ...result, bytes: result.bytes === null ? null : Buffer.from(result.bytes, 'base64') };
}

const input = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const enrollments = input.enrollments.map(entry => ({ ...entry, publicKey: createPublicKey(entry.publicKey) }));
const store = openSingleTargetPublisherStore({ ...input.paths, enrollments });
const staged = openPublisherFixtureStage({ ...input.layout, sourceKey: createPublicKey(input.layout.sourceKey) },
  input.build.stagingRepository);
const registry = {
  name: input.name,
  read: async reference => (await exchange({ type: 'read', reference })).bytes,
  referrers: subject => exchange({ type: 'referrers', subject }),
  put: (reference, { bytes }, { id, owner }) => exchange({ type: 'put-referrer-index', reference, id, owner,
    bytes: bytes.toString('base64') }),
};
try {
  await once(process, 'message', { signal: disconnected.signal }); // The broker must be listening before admission.
  const worker = createSingleTargetPublisher({ store, stagedArtifacts: new Map([[singleTargetStageKey(input.build), staged]]),
    registries: new Map([[input.name, registry]]) });
  const result = await worker.run(Buffer.from(input.wire, 'base64'));
  if (process.connected) process.send({ type: 'result', result });
} finally {
  store.close();
  if (process.connected) process.disconnect();
}
