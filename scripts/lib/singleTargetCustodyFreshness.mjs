/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { closeSync, openSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { gatewayCustodyJson } from './gatewayCustodyEncoding.mjs';
import { publisherHash } from './releasePublisherRequest.mjs';

const schema = `CREATE TABLE freshness (id INTEGER PRIMARY KEY CHECK (id = 1), scope TEXT NOT NULL,
  sequence INTEGER NOT NULL CHECK (sequence > 0), phase TEXT NOT NULL CHECK (phase IN ('current', 'pending')),
  head TEXT NOT NULL CHECK (length(head) = 64), intent TEXT CHECK (intent IS NULL OR length(intent) = 64),
  CHECK ((phase = 'pending') = (intent IS NOT NULL))) STRICT`;
const isDigest = value => typeof value === 'string' && value.length === 64 && /^[a-f0-9]{64}$/u.test(value);
const custodyScope = ({ registry, lineage, config }) => gatewayCustodyJson({ registry, lineage, config });

export function freshnessFileIdentity(path) {
  requireReceipt(isAbsolute(path) && realpathSync(path) === path, 'The custody freshness path is unavailable.');
  const file = statSync(path, { bigint: true });
  requireReceipt(file.isFile() && file.size <= 65_536n, 'The custody freshness file is unavailable.');
  return { device: String(file.dev), inode: String(file.ino), uid: String(file.uid), mode: String(file.mode) };
}

function openCheckpoint(path, readOnly) {
  const db = new DatabaseSync(path, { readOnly });
  try {
    db.exec('PRAGMA busy_timeout = 1000');
    requireReceipt(db.prepare('PRAGMA journal_mode').get().journal_mode === 'delete', 'The custody checkpoint requires DELETE mode.');
    if (!readOnly) db.exec('PRAGMA synchronous = EXTRA');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function initializeCustodyFreshness(path, snapshot) {
  requireReceipt(isDigest(snapshot.head), 'An exact initial custody head is required.');
  closeSync(openSync(path, 'wx', 0o644));
  const db = openCheckpoint(path, false);
  try {
    db.exec(schema);
    db.prepare("INSERT INTO freshness VALUES (1, ?, 1, 'current', ?, NULL)").run(publisherHash(custodyScope(snapshot)), snapshot.head);
  } finally { db.close(); }
  const { registry, lineage, config } = snapshot;
  return { path, file: freshnessFileIdentity(path), scope: { registry, lineage, config } };
}

/** A fixed checkpoint owned independently of the publisher custody pair. */
export function openCustodyFreshness({ path, file, scope }, { readOnly = true } = {}) {
  const fileBinding = gatewayCustodyJson(file);
  const matchesFile = () => requireReceipt(gatewayCustodyJson(freshnessFileIdentity(path)) === fileBinding,
    'The custody freshness file differs from enrollment.');
  matchesFile();
  const db = openCheckpoint(path, readOnly);
  const fingerprint = publisherHash(custodyScope(scope));
  function read() {
    matchesFile();
    const saved = db.prepare('SELECT scope, sequence, phase, head, intent FROM freshness WHERE id = 1').get();
    requireReceipt(saved?.scope === fingerprint && Number.isSafeInteger(saved.sequence) && saved.sequence > 0 && isDigest(saved.head) &&
      (saved.phase === 'current' ? saved.intent === null : saved.phase === 'pending' && isDigest(saved.intent)),
    'The custody freshness record is unavailable.');
    return { sequence: saved.sequence, phase: saved.phase, head: saved.head, intent: saved.intent };
  }

  function arm(expected, intent) {
    requireReceipt(!readOnly && isDigest(intent), 'A writable checkpoint and exact custody intent are required.');
    const saved = read();
    const sequence = saved.sequence + 1;
    requireReceipt(saved.phase === 'current' && saved.sequence === expected.sequence && saved.head === expected.head &&
      Number.isSafeInteger(sequence), 'The current custody checkpoint differs.');
    const result = db.prepare(`UPDATE freshness SET sequence = ?, phase = 'pending', intent = ?
      WHERE id = 1 AND scope = ? AND phase = 'current' AND sequence = ? AND head = ?`)
      .run(sequence, intent, fingerprint, saved.sequence, saved.head);
    requireReceipt(result.changes === 1, 'The current custody checkpoint changed.');
    return { sequence, phase: 'pending', head: saved.head, intent };
  }

  function finalize(pending, head) {
    requireReceipt(!readOnly && pending?.phase === 'pending' && isDigest(head) && head !== pending.head,
      'A writable checkpoint and an advanced custody head are required.');
    matchesFile();
    const result = db.prepare(`UPDATE freshness SET phase = 'current', head = ?, intent = NULL
      WHERE id = 1 AND scope = ? AND phase = 'pending' AND sequence = ? AND head = ? AND intent = ?`)
      .run(head, fingerprint, pending.sequence, pending.head, pending.intent);
    requireReceipt(result.changes === 1, 'The pending custody checkpoint changed.');
    return { sequence: pending.sequence, phase: 'current', head, intent: null };
  }

  function assertCurrent(snapshot) {
    const saved = read();
    requireReceipt(custodyScope(snapshot) === custodyScope(scope) && saved.phase === 'current' && saved.head === snapshot.head,
      'Publisher custody freshness is unavailable.');
  }

  return { read, arm, finalize, assertCurrent, close: () => db.close() };
}
