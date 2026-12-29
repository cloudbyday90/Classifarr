/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { supervisorProbeResources } from '../bootstrap/embeddedProbeDiagnostics.mjs';

test('reports whole numbers about the supervisor and nothing else', () => {
  const resources = supervisorProbeResources();
  expect(Object.keys(resources)).toEqual(['scope', 'rssBytes', 'availableMemoryBytes', 'constrainedMemoryBytes']);
  expect(resources.scope).toBe('supervisor');
  expect(resources.rssBytes).toBeGreaterThan(0);
  expect(Number.isSafeInteger(resources.rssBytes)).toBe(true);
});
