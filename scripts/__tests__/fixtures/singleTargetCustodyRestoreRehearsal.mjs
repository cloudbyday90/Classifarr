/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { indexMediaType } from '../../lib/localStagingRegistry.mjs';
import { coordinatorUid, runSupervisorActor } from './singleTargetSupervisorIdentity.mjs';

const script = 'singleTargetCustodyRestoreProcess.mjs';

export function createCustodyRestoreRehearsal({ paths, files, indexPath, bytes }) {
  const run = command => runSupervisorActor(script, [], coordinatorUid, { ...command, paths, files });
  return {
    async capture(generation, head) {
      assert.deepEqual(await run({ action: 'capture', generation, head }), { captured: generation });
    },

    async verify({ before, current, exchange, reader, writer }) {
      assert.notEqual(before, current);
      const headers = { Authorization: reader, Accept: indexMediaType };
      for (const member of [0, 1]) {
        const mismatched = [current, current];
        mismatched[member] = before;
        try {
          assert.deepEqual(await run({ action: 'restore', generation: 'before', member }), mismatched);
          assert.equal((await exchange(indexPath, 'GET', headers)).status, 503);
          assert.equal((await exchange('manifests/latest', 'GET', headers)).status, 503);
          const refused = await exchange(indexPath, 'PUT', { Authorization: writer, 'Content-Type': indexMediaType,
            'Content-Length': bytes.length }, bytes);
          assert.equal(refused.status, 503);
        } finally {
          assert.deepEqual(await run({ action: 'restore', generation: 'current', member }), [current, current]);
        }
        const visible = await exchange(indexPath, 'GET', headers);
        assert.deepEqual([visible.status, visible.bytes], [200, bytes]);
        assert.equal((await exchange('manifests/latest', 'GET', headers)).status, 404);
      }
    },
  };
}
