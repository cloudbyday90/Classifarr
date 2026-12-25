/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { inspectRuntimeMemory, readRuntimeMemory } from './runtimeMemoryBudget.mjs';
import { DISCOVERY_START_HEADROOM } from './discoveryMemoryBudget.mjs';

const MIB = 1024 * 1024;
const WORK = Object.freeze({
  ingestion: { bytes: 128 * MIB, maximum: 2 },
  queue: { bytes: 64 * MIB, maximum: 25 },
  discovery: { bytes: DISCOVERY_START_HEADROOM, maximum: 1 },
  // Small text requests one at a time. It starts only when no sync or queued task is active.
  embedding: { bytes: 64 * MIB, maximum: 1 },
});

const YIELDS_TO_FOREGROUND = new Set(['discovery', 'embedding']);

/** Cooperative, process-local budget. Database ownership remains authoritative. */
export function createBackgroundResourceAdmission({ readMemory = readRuntimeMemory, onDecision = null } = {}) {
  const active = { ingestion: 0, queue: 0, discovery: 0, embedding: 0 };
  const recovering = { ingestion: false, queue: false, discovery: false, embedding: false };
  let reserved = 0;
  // Opt-in aggregate diagnostics only. Never expose a permit or mutable policy state.
  const observe = (kind, allowed, reason, budget = {}) => {
    if (!onDecision) return;
    try { onDecision(Object.freeze({ kind, allowed, reason, reservedBytes: reserved, ...budget })); }
    catch { /* Diagnostics cannot reject work or leak a reservation. */ }
  };

  return {
    tryAcquire(kind, { onDecision: onAttemptDecision = null } = {}) {
      if (!Object.hasOwn(WORK, kind)) throw new TypeError('Unknown background work class');
      const { bytes, maximum } = WORK[kind];
      const attemptDecision = (allowed, reason, budget = {}, raw = null) => {
        if (!onAttemptDecision) return;
        try { onAttemptDecision(Object.freeze({ phase: 'shared_admission', allowed, reason,
          active: Object.freeze({ ...active }), reservedBytes: reserved,
          constrainedBytes: raw?.constrained,
          effectiveLimitBytes: raw?.constrained > 0 ? Math.min(raw.constrained, raw.total) : raw?.total, ...budget })); }
        catch { /* Observation must never change the admission decision. */ }
      };
      let memory, raw;
      if (active[kind] >= maximum || (YIELDS_TO_FOREGROUND.has(kind) && active.ingestion + active.queue > 0)) {
        observe(kind, false, 'busy');
        attemptDecision(false, 'busy');
        return { allowed: false, reason: 'busy' };
      }
      try { raw = readMemory(); memory = inspectRuntimeMemory(raw); } catch { /* Unknown telemetry fails closed. */ }
      if (!memory) {
        recovering[kind] = true;
        observe(kind, false, 'memory_unknown');
        attemptDecision(false, 'memory_unknown');
        return { allowed: false, reason: 'memory_unknown' };
      }
      const hysteresis = recovering[kind] ? 64 * MIB : 0;
      const required = memory.reserve + reserved + bytes + hysteresis;
      const budget = onDecision || onAttemptDecision ? { availableBytes: memory.available, reserveBytes: memory.reserve,
        workBytes: bytes, hysteresisBytes: hysteresis, requiredBytes: required } : undefined;
      if (memory.available < required) {
        recovering[kind] = true;
        observe(kind, false, 'memory_pressure', budget);
        attemptDecision(false, 'memory_pressure', budget, raw);
        return { allowed: false, reason: 'memory_pressure' };
      }
      recovering[kind] = false;
      attemptDecision(true, null, budget, raw);
      const reservedBefore = reserved;
      active[kind] += 1;
      reserved += bytes;
      if (onDecision) observe(kind, true, null, { ...budget, reservedBytes: reservedBefore });
      let released = false;
      return {
        allowed: true,
        release() {
          if (released) return;
          released = true;
          active[kind] -= 1;
          reserved -= bytes;
        },
      };
    },
  };
}

export const backgroundResourceAdmission = createBackgroundResourceAdmission();
