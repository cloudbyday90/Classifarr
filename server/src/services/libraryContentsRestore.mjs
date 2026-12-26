/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
/**
 * All three are about the libraries before the restore, and a library ID can mean another library after it.
 * Placement from contents is off afterwards for every library, also for one that a restore keeps: it was turned on for
 * the rules, limits and thresholds that the library had then. The caller owns the transaction.
 */
export async function resetLibraryContentsForRestore(client) {
  await client.query('DELETE FROM library_contents_self_checks');
  await client.query('DELETE FROM classification_contents_scores');
  await client.query(`UPDATE libraries SET contents_placement_enabled_at = NULL, contents_placement_confirmed_version = NULL
    WHERE contents_placement_enabled_at IS NOT NULL`);
}
