/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { coordinatorUid, runSupervisorActor } from './singleTargetSupervisorIdentity.mjs';

const script = 'singleTargetCustodyRestoreProcess.mjs';

export function createCustodyRestoreRehearsal({ paths, files }) {
  const run = command => runSupervisorActor(script, [], coordinatorUid, { ...command, paths, files });
  return {
    async capture(generation, head) {
      assert.deepEqual(await run({ action: 'capture', generation, head }), { captured: generation });
    },

    async withOlderPair({ before, current }, verify) {
      try {
        assert.deepEqual(await run({ action: 'restore', generation: 'before', member: 0 }), [before, current]);
        assert.deepEqual(await run({ action: 'restore', generation: 'before', member: 1 }), [before, before]);
        await verify();
      } finally {
        await run({ action: 'restore', generation: 'current', member: 0 });
        assert.deepEqual(await run({ action: 'restore', generation: 'current', member: 1 }), [current, current]);
      }
    },

    async verify({ before, current }, probes) {
      assert.notEqual(before, current);
      for (const member of [0, 1]) {
        const mismatched = [current, current];
        mismatched[member] = before;
        try {
          assert.deepEqual(await run({ action: 'restore', generation: 'before', member }), mismatched);
          await probes.assertDenied();
        } finally {
          assert.deepEqual(await run({ action: 'restore', generation: 'current', member }), [current, current]);
        }
        await probes.assertAvailable();
      }
    },
  };
}
