/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { memoryUsage, availableMemory, constrainedMemory } from 'node:process';

const number = value => Number.isFinite(value) && value >= 0 ? Math.min(Math.round(value), Number.MAX_SAFE_INTEGER) : null;

/** Memory of the supervisor only. An unavailable value is null; it never interrupts a check. */
export function supervisorProbeResources() {
  const read = getter => { try { return number(getter()); } catch { return null; } };
  return { scope: 'supervisor', rssBytes: read(memoryUsage.rss),
    availableMemoryBytes: read(availableMemory), constrainedMemoryBytes: read(constrainedMemory) };
}
