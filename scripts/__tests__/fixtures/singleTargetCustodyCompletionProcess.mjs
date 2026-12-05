/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { initializeCustodyCompletionJournal, matchesCustodyCompletion, saveCustodyCompletion } from '../../lib/singleTargetCustodyCompletionJournal.mjs';
import { openCustodyFreshness } from '../../lib/singleTargetCustodyFreshness.mjs';
import { custodyAdmissionCompletion, custodyAdmissionIntent, decodeCustodyCommitInput, inspectCustodyAdmission } from './singleTargetCustodyCommitEvidence.mjs';
import { gatewayCustodyFiles } from './singleTargetGatewayAdmission.mjs';
import { assertFreshnessProtected, assertIdentity, assertJournalProtected, assertReadOnlyCustody, completionObserverUid,
  freshnessUid, gatewayUid } from './singleTargetSupervisorIdentity.mjs';

function provision({ keyPath, journalPath }) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  writeFileSync(keyPath, privateKey.export({ format: 'pem', type: 'pkcs8' }), { flag: 'wx', mode: 0o600 });
  initializeCustodyCompletionJournal(journalPath);
  return { publicKey: publicKey.export({ format: 'pem', type: 'spki' }) };
}

function readLaunch(path) {
  const file = lstatSync(path);
  assert.ok(file.isFile() && file.uid === 0 && (file.mode & 0o222) === 0 && file.size <= 32_768,
    'The custody completion launch is unavailable.');
  const input = JSON.parse(readFileSync(path, 'utf8'));
  return { ...input, options: decodeCustodyCommitInput(input.requests, input.promotionWire) };
}

function inspect({ options, files }) {
  assert.deepEqual(gatewayCustodyFiles(options.paths), files, 'The completion custody files differ from enrollment.');
  return inspectCustodyAdmission(options);
}

async function waitForObserverExit(boundary) {
  const disconnected = once(process, 'disconnect');
  process.send({ atObserverBarrier: boundary });
  await disconnected;
}

async function observe(input, stopAt) {
  const { freshness, options, keyPath, journalPath, publicKey } = input;
  assertFreshnessProtected(freshness.path);
  const checkpoint = openCustodyFreshness(freshness);
  try {
    const pending = checkpoint.read();
    const before = inspect(input);
    assert.equal(pending.phase, 'pending');
    assert.deepEqual(before.scope, freshness.scope);
    assert.deepEqual(before.heads, [pending.head, pending.head]);
    assert.equal(before.job, null);
    assert.equal(custodyAdmissionIntent(options.wire, before), pending.intent);
    const committed = once(process, 'message');
    process.send({ observing: true });
    const [confirmation] = await committed;
    assert.equal(confirmation, 'committed');
    assert.deepEqual(checkpoint.read(), pending);
    const completion = custodyAdmissionCompletion(freshness, pending, options.wire, inspect(input));
    assert.ok(completion, 'The observed admission did not produce the enrolled completion.');
    if (stopAt === 'before-insert') return await waitForObserverExit(stopAt);
    saveCustodyCompletion(journalPath, completion.statement, readFileSync(keyPath), publicKey);
    if (stopAt === 'after-commit') return await waitForObserverExit(stopAt);
    process.send({ saved: true });
  } finally { checkpoint.close(); }
}

function journalIsEmpty(input) {
  assertJournalProtected(input);
  const db = new DatabaseSync(input.journalPath, { readOnly: true });
  try { return db.prepare('SELECT NOT EXISTS (SELECT 1 FROM completion) AS empty').get().empty === 1; }
  finally { db.close(); }
}

async function recover(input, pauseBeforeFinalize) {
  const { freshness, options, journalPath, publicKey } = input;
  assertJournalProtected(input);
  const checkpoint = openCustodyFreshness(freshness, { readOnly: false });
  try {
    const pending = checkpoint.read();
    if (pending.phase !== 'pending') return null;
    const completion = custodyAdmissionCompletion(freshness, pending, options.wire, inspect(input));
    if (!completion || !matchesCustodyCompletion(journalPath, completion.statement, publicKey)) return null;
    if (pauseBeforeFinalize) {
      const proceed = once(process, 'message');
      process.send({ atFinalizeBarrier: true });
      const [command] = await proceed;
      assert.equal(command, 'finalize');
    }
    return checkpoint.finalize(pending, completion.head);
  } finally { checkpoint.close(); }
}

try {
  const [, , action, launch, stopAt] = process.argv;
  if (action === 'provision') {
    assertIdentity(completionObserverUid, gatewayUid);
    const [paths] = await once(process, 'message');
    process.send(provision(paths));
  } else {
    assert.ok(['observe', 'pause', 'recover', 'check-empty'].includes(action));
    assertIdentity(action === 'observe' ? completionObserverUid : freshnessUid, gatewayUid);
    const input = readLaunch(launch);
    assertReadOnlyCustody(input.options.paths);
    if (action === 'observe') {
      assert.ok([undefined, 'before-insert', 'after-commit'].includes(stopAt));
      await observe(input, stopAt);
    } else if (action === 'check-empty') {
      process.send({ empty: journalIsEmpty(input) });
    } else {
      process.send(await recover(input, action === 'pause') ?? { accepted: false });
    }
  }
} finally {
  if (process.connected) process.disconnect();
}
