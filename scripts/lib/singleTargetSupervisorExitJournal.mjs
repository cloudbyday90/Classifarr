/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createPublicKey, verify } from 'node:crypto';
import { closeSync, openSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';

const maxJournalBytes = 64 * 1024;
const maxObservationBytes = 512;
const readProof = 'SELECT observation, signature FROM gateway_exit_proof WHERE id = 1';

function verifiedSignature(saved, expected, publicKey) {
  const key = createPublicKey(publicKey);
  requireReceipt(Buffer.isBuffer(expected) && expected.length > 0 && expected.length <= maxObservationBytes &&
    saved?.observation instanceof Uint8Array && Buffer.from(saved.observation).equals(expected) &&
    saved.signature instanceof Uint8Array && saved.signature.length === 64 && key.asymmetricKeyType === 'ed25519' &&
    verify(null, expected, key, saved.signature), 'The supervisor exit proof did not match enrollment.');
  return Buffer.from(saved.signature);
}

function openJournal(path, readOnly) {
  const file = statSync(path);
  requireReceipt(file.isFile() && file.size <= maxJournalBytes, 'The supervisor exit journal is unavailable.');
  const db = new DatabaseSync(path, { readOnly });
  try {
    requireReceipt(db.prepare('PRAGMA journal_mode').get().journal_mode === 'delete', 'The supervisor journal requires DELETE mode.');
    db.exec('PRAGMA busy_timeout = 1000');
    if (!readOnly) db.exec('PRAGMA synchronous = EXTRA');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function initializeSupervisorExitJournal(path) {
  closeSync(openSync(path, 'wx', 0o640));
  const db = openJournal(path, false);
  try {
    db.exec(`CREATE TABLE gateway_exit_proof (id INTEGER PRIMARY KEY CHECK (id = 1),
      observation BLOB NOT NULL CHECK (length(observation) BETWEEN 1 AND ${maxObservationBytes}),
      signature BLOB NOT NULL CHECK (length(signature) = 64)) STRICT`);
  } finally { db.close(); }
}

export function readSupervisorExitProof(path, observation, publicKey) {
  const db = openJournal(path, true);
  try {
    const saved = db.prepare(readProof).get();
    return saved ? verifiedSignature(saved, observation, publicKey) : null;
  } finally { db.close(); }
}

export function saveSupervisorExitProof(path, observation, publicKey, signature) {
  verifiedSignature({ observation, signature }, observation, publicKey);
  const db = openJournal(path, false);
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT INTO gateway_exit_proof VALUES (1, ?, ?) ON CONFLICT DO NOTHING').run(observation, signature);
      verifiedSignature(db.prepare(readProof).get(), observation, publicKey);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally { db.close(); }
  return readSupervisorExitProof(path, observation, publicKey);
}

/** Import only the requested observation into its still-current witnessed authority. */
export function recoverSupervisorExit(authority, { journalPath, grant, publicKey }) {
  const observation = authority.exitObservationBytes(grant, publicKey);
  const signature = readSupervisorExitProof(journalPath, observation, publicKey);
  if (!signature) return false;
  authority.recordGatewayExit(grant, signature);
  return authority.retireObserved(grant);
}
