/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/**
 * Description vectors that a live request already had computed, kept in this process until the request is scored.
 * They are addressed by the hash of the description and the embedding configuration, and are never saved.
 */
export function createDescriptionVectorMemory({ maximum = 32 } = {}) {
  const held = new Map();
  return {
    remember(hash, { identity, vector, configKey }) {
      held.delete(hash);
      held.set(hash, { identity, vector, configKey });
      if (held.size > maximum) held.delete(held.keys().next().value);
    },
    recall(hash, configKey) {
      const entry = held.get(hash);
      return entry?.configKey === configKey ? { identity: entry.identity, vector: entry.vector } : null;
    },
  };
}

export const descriptionVectorMemory = createDescriptionVectorMemory();
