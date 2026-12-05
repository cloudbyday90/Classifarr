/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createPublicKey, sign, verify } from 'node:crypto';
import { closeSync, openSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';

const maxStatementBytes = 1024;

function withJournal(path, readOnly, use) {
  const file = statSync(path);
  requireReceipt(file.isFile() && file.size <= 65_536, 'The custody completion journal is unavailable.');
  const db = new DatabaseSync(path, { readOnly });
  try {
    db.exec('PRAGMA busy_timeout = 1000');
    requireReceipt(db.prepare('PRAGMA journal_mode').get().journal_mode === 'delete', 'The completion journal requires DELETE mode.');
    if (!readOnly) db.exec('PRAGMA synchronous = EXTRA');
    return use(db);
  } finally { db.close(); }
}

export function initializeCustodyCompletionJournal(path) {
  closeSync(openSync(path, 'wx', 0o640));
  withJournal(path, false, db => db.exec(`CREATE TABLE completion (id INTEGER PRIMARY KEY CHECK (id = 1),
    statement BLOB NOT NULL CHECK (length(statement) BETWEEN 1 AND ${maxStatementBytes}),
    signature BLOB NOT NULL CHECK (length(signature) = 64)) STRICT`));
}

export function matchesCustodyCompletion(path, statement, publicKey) {
  const key = createPublicKey(publicKey);
  requireReceipt(key.asymmetricKeyType === 'ed25519' && Buffer.isBuffer(statement) &&
    statement.length > 0 && statement.length <= maxStatementBytes, 'An exact custody completion and Ed25519 key are required.');
  return withJournal(path, true, db => {
    const saved = db.prepare('SELECT statement, signature FROM completion WHERE id = 1').get();
    return Boolean(saved && statement.equals(saved.statement) && saved.signature.length === 64 &&
      verify(null, statement, key, saved.signature));
  });
}

export function saveCustodyCompletion(path, statement, privateKey, publicKey) {
  const signature = sign(null, statement, privateKey);
  const key = createPublicKey(publicKey);
  requireReceipt(key.asymmetricKeyType === 'ed25519' && verify(null, statement, key, signature),
    'The custody completion signer differs from enrollment.');
  withJournal(path, false, db => db.prepare('INSERT INTO completion VALUES (1, ?, ?)').run(statement, signature));
  requireReceipt(matchesCustodyCompletion(path, statement, publicKey), 'The committed custody completion could not be verified.');
}
