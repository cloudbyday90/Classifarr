/* Classifarr - Copyright (C) 2024-2027 Classifarr Contributors - GPL-3.0 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const HOUR = 3_600_000;
const monthStart = now => { const day = new Date(now); return Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), 1); };
const rounded = hours => Math.round(hours * 100) / 100;

/**
 * Counts the core-hours of the remote machine in the current month. GitHub shows its own count only on the billing
 * page, so this one decides when to warn and when to stop, with a reserve for time it cannot see.
 */
export function openLedger(file, { allowance }) {
  const read = () => {
    if (!existsSync(file)) return [];
    try { return JSON.parse(readFileSync(file, 'utf8')); } catch (error) { throw new Error(`The count of machine time cannot be read: ${file}`, { cause: error }); }
  };
  const save = times => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(`${file}.${process.pid}`, JSON.stringify(times));
    renameSync(`${file}.${process.pid}`, file);
  };
  const ledger = {
    record({ from, to, cores }) { save([...read().filter(time => time.to > monthStart(from)), { from, to, cores }]); },
    stoppedAt(now) { save(read().map(time => ({ ...time, to: Math.max(time.from, Math.min(time.to, now)) }))); },
    usedThisMonth(now = Date.now()) {
      let end = monthStart(now), used = 0;
      for (const { from, to, cores } of read().sort((a, b) => a.from - b.from)) {
        used += Math.max(0, to - Math.max(from, end)) * cores;
        end = Math.max(end, to);
      }
      return rounded(used / HOUR);
    },
    state(now = Date.now()) {
      const used = ledger.usedThisMonth(now);
      const level = (used >= allowance * 8 / 9 && 'stop') || (used >= allowance * 2 / 3 && 'warn') || 'ok';
      return { used, allowance, level };
    },
  };
  return ledger;
}
