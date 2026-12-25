/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createHash } from 'node:crypto';
import { INVENTORY_DESCRIPTION_PROJECTION_VERSION, projectInventoryDescription } from '../../services/inventoryDescriptionProjection.mjs';
import { toLibraryRow, toRequestMetadata } from './generatedInstallations.mjs';

/** A local model that only knows the made-up descriptions. */
export const MODEL = Object.freeze({ provider: 'ollama', model: 'invented-embed:latest', digest: 'd'.repeat(64) });
export const EMBEDDING_CONFIG = Object.freeze({ rag_enabled: true, embedding_provider_mode: 'separate_ollama',
  embedding_ollama_host: 'localhost', embedding_ollama_port: 11434, embedding_ollama_model: MODEL.model });

const ROWS_PER_INSERT = 1000;

export const describeTitle = ({ key, description }) => (description ? `Made-up description of ${key}.` : '');
export const hashDescription = text => createHash('sha256').update(projectInventoryDescription({ metadata: { overview: text } }).text).digest('hex');

/** Answers like the local model of an installation, and counts how often it was asked for a vector. */
export function createModel(titles) {
  const vectors = new Map(titles.filter(({ description }) => description).map(title => [describeTitle(title), title.description]));
  const model = { asked: 0, available: true, create: () => ({ ...MODEL, close() {},
    async inspect() {
      if (!model.available) throw new Error('private address refused');
      return { ...MODEL, dimensions: vectors.values().next().value.length };
    },
    async embedBatch([text]) { model.asked++; return [vectors.get(text)]; } }) };
  return model;
}

async function insertRows(database, rows, sql) {
  for (let index = 0; index < rows.length; index += ROWS_PER_INSERT) {
    await database.query(sql, [JSON.stringify(rows.slice(index, index + ROWS_PER_INSERT))]);
  }
}

/** Stores a title as an item of a library, as a sync leaves it. `ids` replaces the IDs it is known by. */
export function insertItems(database, items) {
  return insertRows(database, items.map(({ title, libraryId, ids = { tmdb_id: title.tmdbId } }) => {
    const row = toLibraryRow(title, libraryId);
    return { ...row, tmdb_id: null, ...ids, external_id: `${title.key}:${libraryId}`, title: `Invented ${title.key}`,
      metadata: { ...row.metadata, overview: describeTitle(title) } };
  }), `INSERT INTO media_server_items
      (library_id, media_type, tmdb_id, imdb_id, tvdb_id, media_server_id, external_id, title, year, genres, studio, content_rating, metadata)
    SELECT library_id, media_type, tmdb_id, imdb_id, tvdb_id, (SELECT max(id) FROM media_server), external_id, title, year, genres, studio, content_rating, metadata
    FROM jsonb_to_recordset($1::jsonb) AS row(library_id integer, media_type text, tmdb_id integer, imdb_id text, tvdb_id integer,
      external_id text, title text, year integer, genres text[], studio text, content_rating text, metadata jsonb)`);
}

export function insertVectors(database, titles) {
  return insertRows(database, titles.filter(({ description }) => description).map(title => ({
    hash: hashDescription(describeTitle(title)), dimensions: title.description.length, vector: JSON.stringify(title.description) })),
  `INSERT INTO inventory_description_vector_cache (projection_version, model_name, model_digest, dimensions, description_hash, embedding)
    SELECT '${INVENTORY_DESCRIPTION_PROJECTION_VERSION}', '${MODEL.model}', '${MODEL.digest}', dimensions, hash, vector::vector
    FROM jsonb_to_recordset($1::jsonb) AS row(hash text, dimensions integer, vector text)`);
}

/** A generated installation in the database, each library with rules that let every title in. */
export async function storeInstallation(database, { titles, libraryIds }) {
  const ids = new Map();
  await database.query("INSERT INTO media_server (type, name, url, api_key) VALUES ('plex', 'Invented source', 'http://unused.invalid', 'invented')");
  for (const id of libraryIds) {
    const { mediaType } = titles.find(title => title.libraryIds.includes(id));
    const { rows: [library] } = await database.query(`INSERT INTO libraries (name, external_id, media_type, is_active)
      VALUES ('Invented library ' || $1::text, 'invented-' || gen_random_uuid()::text, $2, true) RETURNING id`, [id, mediaType]);
    await database.query(`INSERT INTO library_policies (library_id, name, enabled, trust_rag, trust_patterns, trust_history)
      VALUES ($1, 'Invented rules', true, false, false, false)`, [library.id]);
    ids.set(id, library.id);
  }
  const stored = titles.map(title => ({ ...title, libraryIds: title.libraryIds.map(id => ids.get(id)) }));
  await insertItems(database, stored.flatMap(title => title.libraryIds.map(libraryId => ({ title, libraryId }))));
  await insertVectors(database, stored);
  return { titles: stored, libraryIds: [...ids.values()] };
}

/** The body of a request that brings its own metadata, so nothing has to be looked up. */
export function toRequestBody(title) {
  const { certification, contentAnalysis: _detectedLater, ...metadata } = toRequestMetadata(title);
  return { ...metadata, title: `Invented ${title.key}`, overview: describeTitle(title) || 'A title without a known description.',
    content_rating: certification };
}
