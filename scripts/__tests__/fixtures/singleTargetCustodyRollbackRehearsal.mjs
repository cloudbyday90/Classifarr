/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { indexMediaType } from '../../lib/localStagingRegistry.mjs';
import { coordinatorUid, gatewayUid, receive, runSupervisorActor, startSupervisorActor } from './singleTargetSupervisorIdentity.mjs';

const script = 'singleTargetCustodyRollbackProcess.mjs';

export async function rehearseCustodyRollback({ paths, checkpoint, exchange, reader, writer, indexPath, bytes }) {
  const headers = { Authorization: reader, Accept: indexMediaType };
  async function assertAvailable() {
    const visible = await exchange(indexPath, 'GET', headers);
    assert.deepEqual([visible.status, visible.bytes], [200, bytes]);
    assert.equal((await exchange('manifests/latest', 'GET', headers)).status, 404);
  }
  await assertAvailable();

  const { child, exited } = startSupervisorActor(script, [], coordinatorUid);
  const { spilled } = await receive(child, { action: 'spill', paths, checkpoint });
  assert.equal(spilled.length, 2);
  assert.ok(child.kill('SIGKILL'));
  assert.deepEqual(await exited, [null, 'SIGKILL']);

  const run = (action, uid = coordinatorUid) => runSupervisorActor(script, [], uid, { action, paths, checkpoint });
  assert.deepEqual(await run('snapshot'), spilled);
  assert.deepEqual(await run('probe', gatewayUid), { recoveryRequired: 2 });
  assert.equal((await exchange(indexPath, 'GET', headers)).status, 503);
  assert.equal((await exchange('manifests/latest', 'GET', headers)).status, 503);
  const refused = await exchange(indexPath, 'PUT', { Authorization: writer, 'Content-Type': indexMediaType,
    'Content-Length': bytes.length }, bytes);
  assert.equal(refused.status, 503);
  assert.deepEqual(await run('snapshot'), spilled);

  assert.deepEqual(await run('recover'), { recovered: 2 });
  await assertAvailable();
}
