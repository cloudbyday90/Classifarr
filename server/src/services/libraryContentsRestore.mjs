/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
/**
 * Both are about the libraries before the restore, and a library ID can mean another library after it.
 * The caller owns the transaction.
 */
export async function resetLibraryContentsForRestore(client) {
  await client.query('DELETE FROM library_contents_self_checks');
  await client.query('DELETE FROM classification_contents_scores');
}
