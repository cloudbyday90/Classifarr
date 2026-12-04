/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { readFileSync } from 'node:fs';
import { hub, ghcr } from './aliasPromotionSyntheticRegistry.mjs';

export function loadArchivedJournalScenario() {
  const path = new URL('../../fixtures/classifarr-archived-receipt-journal-fixture.json', import.meta.url);
  return JSON.parse(readFileSync(path, 'utf8'));
}

// Model the stored legacy wire shape for the synthetic alias. The two slot
// names are part of that format. This fixture performs no registry dispatch.
export function archivedJournalRows(scenario) {
  const { target, sourceRevision, digest, timestamp, operations } = scenario;
  return operations.map(({ ownerId, operationId, resultHash, fenced, hubRequest, ghcrRequest }) => {
    const claim = { ownerId, target, operationId, sourceRevision, digest };
    const slot = requestId => requestId === null ? null : {
      requestId, startedAt: timestamp, acknowledgedAt: fenced ? timestamp : null,
    };
    const journal = JSON.stringify({ schema: 'classifarr.release.alias-dispatch-journal.v1', claim,
      fencedAt: fenced ? timestamp : null, slots: { [hub]: slot(hubRequest), [ghcr]: slot(ghcrRequest) } });
    return { ...claim, journal, resultHash };
  });
}
