/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import * as db from '../config/database.mjs';

/**
 * Whether an AI provider is set up: one of its own, or the Ollama fallback. Read from the saved configuration, because
 * a provider that is out of reach or paused by its budget leaves the router without one too, and those come back.
 */
async function readHasProvider(database) {
  const { rows: [config] } = await database.query(
    'SELECT primary_provider, ollama_fallback_enabled FROM ai_provider_config WHERE id = 1');
  return (config?.primary_provider ?? 'none') !== 'none' || config?.ollama_fallback_enabled === true;
}

/** Whether the operator runs Classifarr without AI. A configuration that cannot be read never counts as "no AI". */
export async function isAiProviderAbsent(database = db) {
  try { return !(await readHasProvider(database)); } catch { return false; }
}

/** Whether a provider is certainly set up. A configuration that cannot be read never counts as a provider either. */
export async function isAiProviderConfigured(database = db) {
  try { return await readHasProvider(database); } catch { return false; }
}
