/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, chownSync } from 'node:fs';
import { indexMediaType } from '../../lib/localStagingRegistry.mjs';
import { openCustodyFreshness } from '../../lib/singleTargetCustodyFreshness.mjs';
import { freshnessUid, gatewayUid, localForkOptions, receive } from './singleTargetSupervisorIdentity.mjs';

export async function prepareCustodyFreshnessRehearsal({ snapshot, handoff, promotionWire }) {
  const directory = '/freshness';
  chmodSync(directory, 0o755);
  chownSync(directory, freshnessUid, gatewayUid);
  async function run(command) {
    const child = fork(new URL('./singleTargetCustodyFreshnessProcess.mjs', import.meta.url), {
      ...localForkOptions, uid: freshnessUid, gid: gatewayUid,
    });
    const exited = once(child, 'close');
    const report = await receive(child, command);
    assert.deepEqual(await exited, [0, null]);
    return report;
  }
  const freshness = await run({ action: 'initialize', path: `${directory}/checkpoint.sqlite`, snapshot });
  const arm = checkpoint => run({ action: 'arm', freshness: checkpoint, handoff, promotionWire,
    expected: { sequence: 1, head: snapshot.head } });
  return { freshness,
    arm: () => arm(freshness),
    async otherPendingCheckpoint() {
      const other = await run({ action: 'initialize', path: `${directory}/other.sqlite`, snapshot });
      await arm(other);
      return other;
    },
    read(checkpoint = freshness) {
      const store = openCustodyFreshness(checkpoint);
      try { return store.read(); }
      finally { store.close(); }
    },
  };
}

export function custodyFreshnessProbes({ exchange, reader, writer, indexPath, bytes }) {
  const headers = { Authorization: reader, Accept: indexMediaType };
  return {
    async assertDenied() {
      assert.equal((await exchange(indexPath, 'GET', headers)).status, 503);
      assert.equal((await exchange('manifests/latest', 'GET', headers)).status, 503);
      const refused = await exchange(indexPath, 'PUT', { Authorization: writer, 'Content-Type': indexMediaType,
        'Content-Length': bytes.length }, bytes);
      assert.equal(refused.status, 503);
    },
    async assertAvailable() {
      const visible = await exchange(indexPath, 'GET', headers);
      assert.deepEqual([visible.status, visible.bytes], [200, bytes]);
      assert.equal((await exchange('manifests/latest', 'GET', headers)).status, 404);
    },
  };
}
