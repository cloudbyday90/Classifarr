/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { nextTick, stderr } from 'node:process';
import { setTimeout as wait } from 'node:timers/promises';
import pg from 'pg';

const LOST_CONNECTION_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT']);
/** About nine seconds together. */
export const RECONNECT_DELAYS_MS = Object.freeze([250, 500, 1000, 2500, 5000]);

export const isLostConnection = error => LOST_CONNECTION_CODES.has(error?.code) || error?.message === 'Connection terminated unexpectedly';

/** Past the consoles that the suites silence, so that a machine under load shows in the output of a run that passes. */
const writeLine = text => stderr.write(`[integration-test] ${text}\n`);

/**
 * A pool that opens a connection again when the port of the database container drops it. That happens in bursts on a
 * busy machine. Only opening is repeated, when nothing was sent yet: a statement that fails still fails its test.
 */
export class ReconnectingPool extends pg.Pool {
  #delays;
  #report;
  #open = new Set();

  constructor(options, { delays = RECONNECT_DELAYS_MS, report = writeLine } = {}) {
    super(options);
    this.#delays = delays;
    this.#report = report;
    this.on('connect', client => { this.#open.add(client); });
    this.on('remove', client => { this.#open.delete(client); });
  }

  connect(callback) {
    const connected = this.#connect();
    if (!callback) return connected;
    // In a turn of its own: what the callback throws belongs to its caller, not to this promise.
    connected.then(client => nextTick(callback, undefined, client, client.release), error => nextTick(callback, error, undefined, () => {}));
    return undefined;
  }

  async #connect() {
    for (const delay of this.#delays) {
      try {
        return await super.connect();
      } catch (error) {
        if (this.ending || !isLostConnection(error)) throw error;
        this.#report(`Opening a database connection failed (${error.code ?? error.message}). Trying again in ${delay} ms.`);
        await wait(delay);
      }
    }
    return super.connect();
  }

  /**
   * Ends the pool, and does not wait forever for connections that a test never gave back. The server closes those
   * together with the database, which must not end the whole process as an unhandled error.
   *
   * @returns {Promise<number>} how many connections were not given back
   */
  async endWithin(milliseconds) {
    const timer = new AbortController();
    const ended = this.end().then(() => true);
    const inTime = await Promise.race([ended, wait(milliseconds, false, { signal: timer.signal }).catch(() => false)]);
    timer.abort();
    if (inTime) return 0;
    for (const client of this.#open) client.on('error', () => {});
    return this.#open.size;
  }
}
