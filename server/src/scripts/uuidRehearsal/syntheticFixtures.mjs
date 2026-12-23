/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createHash } from 'node:crypto';

/**
 * The rehearsal's synthetic data. `seedSyntheticInstallation` writes a small but connected
 * installation into an empty previous-release database: users, a media server, two
 * libraries with policies, presets and intents (both self-references), items, History rows
 * whose JSON carries declared link paths and immutable evidence, queue tasks that point back
 * at History, embeddings (so HNSW indexes are rebuilt), cached description vectors and error
 * rows. `supplementEmptySurfaces` adds Discord deliveries, queue decision witnesses and
 * retry lineage proofs when a restored copy has none (the local instance had none), always
 * pointing at rows that exist. Both write with triggers disabled on a dedicated session, as
 * the amplifier does, so the ingestion compatibility fence does not apply to fixtures.
 * Values are deterministic, so two runs hash the same evidence.
 */

export const SYNTHETIC_ITEMS_PER_LIBRARY = 12;
export const SUPPLEMENT_ROWS = 6;
const EMBEDDING_DIMENSIONS = 1024;
const DESCRIPTION_DIMENSIONS = 8;

const hex = text => createHash('sha256').update(text).digest('hex');
const vector = (seed, dimensions) => `[${Array.from({ length: dimensions }, (_, index) => (((seed * 31 + index * 17) % 997) + 1) / 1000).join(',')}]`;
const uuidFrom = text => {
  const digest = hex(text);
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
};
const token = (seed, length) => createHash('sha256').update(`token:${seed}`).digest('base64url').slice(0, length);

async function insert(client, sql, params) {
  return (await client.query(sql, params)).rows;
}

async function withTriggersDisabled(pool, work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    // The ingestion fence triggers fire even as a replica; fixtures write as a protocol-aware writer.
    await client.query("SELECT set_config('classifarr.ingestion_protocol', '1', true)");
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // The original failure is the diagnostic.
    }
    throw error;
  } finally {
    client.release();
  }
}

function historyMetadata({ itemId, libraryId, otherLibraryId, policyId, otherPolicyId, serverId, historyId }) {
  const candidates = [
    { library_id: libraryId, policy_id: policyId, score: 91 },
    { library_id: otherLibraryId, policy_id: otherPolicyId, score: 37 },
  ];
  return {
    itemId, item_id: itemId, media_item_id: String(itemId), source_library_id: libraryId, serverId,
    policyResult: {
      library: { library_id: libraryId, policy_id: policyId },
      topCandidate: { library_id: libraryId, policy_id: policyId },
      ranked: candidates,
    },
    classification_details: {
      ranked_candidates: candidates,
      destination_decision: { libraryId, frame: 'v2' },
      current_policy_review: { version: 3, classification_id: historyId, policy: { ranked: candidates } },
      outcome_link: { final_library_id: libraryId },
    },
  };
}

/** Writes the synthetic installation. Returns the row counts it wrote per table. */
export async function seedSyntheticInstallation(pool) {
  return withTriggersDisabled(pool, async client => {
    const written = {};
    const count = (table, rows) => { written[table] = (written[table] ?? 0) + rows; };
    const users = [];
    for (const [username, role] of [['rehearsal_admin', 'admin'], ['rehearsal_operator', 'user']]) {
      users.push((await insert(client, `INSERT INTO users (username, password_hash, role) VALUES ($1, $2, $3) RETURNING id`,
        [username, `synthetic-${hex(username).slice(0, 32)}`, role]))[0].id);
    }
    count('users', users.length);
    const serverId = (await insert(client, `INSERT INTO media_server (type, name, url, api_key, client_identifier)
      VALUES ('plex', 'Synthetic server', 'http://media.invalid:32400', 'synthetic', 'synthetic-server-1') RETURNING id`))[0].id;
    count('media_server', 1);
    const libraries = [];
    for (const [index, mediaType] of ['movie', 'tv'].entries()) {
      const libraryId = (await insert(client, `INSERT INTO libraries (media_server_id, external_id, name, media_type)
        VALUES ($1, $2, $3, $4) RETURNING id`, [serverId, `synthetic-${index + 1}`, `Synthetic ${mediaType} library`, mediaType]))[0].id;
      const policyId = (await insert(client, `INSERT INTO library_policies (library_id, name, created_by) VALUES ($1, $2, $3) RETURNING id`,
        [libraryId, `Synthetic ${mediaType} policy`, users[0]]))[0].id;
      libraries.push({ libraryId, policyId, mediaType });
    }
    count('libraries', 2);
    count('library_policies', 2);

    let basedOn = null;
    for (const key of ['synthetic_base', 'synthetic_derived', 'synthetic_derived_again']) {
      basedOn = (await insert(client, `INSERT INTO content_presets (key, name, signals, is_system, user_id, based_on_preset_id)
        VALUES ($1, $2, '{}'::jsonb, false, $3, $4) RETURNING id`, [key, key.replaceAll('_', ' '), users[1], basedOn]))[0].id;
    }
    count('content_presets', 3);
    let replacedBy = null;
    for (const active of [true, false, false]) {
      replacedBy = (await insert(client, `INSERT INTO policy_intents (policy_id, library_id, source, inference_state, validation_status,
        active, created_by, replaced_by_intent_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [libraries[0].policyId, libraries[0].libraryId, active ? 'native_intent' : 'legacy_presets', active ? 'inferred' : 'partial',
        active ? 'valid' : 'pending_validation', active, users[0], replacedBy]))[0].id;
    }
    count('policy_intents', 3);

    const history = [];
    for (const [libraryIndex, library] of libraries.entries()) {
      const other = libraries[1 - libraryIndex];
      for (let index = 0; index < SYNTHETIC_ITEMS_PER_LIBRARY; index += 1) {
        const ordinal = libraryIndex * SYNTHETIC_ITEMS_PER_LIBRARY + index + 1;
        const itemId = (await insert(client, `INSERT INTO media_server_items (media_server_id, library_id, external_id, tmdb_id, title, year,
          media_type, genres, metadata) VALUES ($1, $2, $3, $4, $5, $6, $7, ARRAY['Drama'], '{}'::jsonb) RETURNING id`,
        [serverId, library.libraryId, `synthetic-item-${ordinal}`, 900000 + ordinal, `Synthetic title ${ordinal}`, 2000 + (ordinal % 20),
          library.mediaType]))[0].id;
        const pending = index >= SYNTHETIC_ITEMS_PER_LIBRARY - 1;
        const historyId = (await insert(client, `INSERT INTO classification_history (media_type, title, year, tmdb_id, library_id, confidence,
          method, reason, status, library_name, pending_identity_key, created_at)
          VALUES ($1, $2, $3, $4, $5, 88.5, 'policy_engine', 'synthetic rehearsal row', $6, $7, $8, timestamp '2026-11-01 00:00:00' + make_interval(mins => $9))
          RETURNING id`,
        [library.mediaType, `Synthetic title ${ordinal}`, 2000 + (ordinal % 20), 900000 + ordinal, pending ? null : library.libraryId,
          pending ? 'awaiting_decision' : 'completed', pending ? null : `Synthetic ${library.mediaType} library`,
          pending ? `item:${itemId}` : null, ordinal]))[0].id;
        history.push({ itemId, historyId, library, other, pending, ordinal });
      }
    }
    count('media_server_items', history.length);
    count('classification_history', history.length);

    const tasks = [];
    for (const row of history) {
      const taskId = (await insert(client, `INSERT INTO task_queue (task_type, payload, status, source, routing_classification_id,
        source_classification_id, created_at) VALUES ('classification', $1::jsonb, $2, 'rehearsal', $3, $3, timestamp '2026-11-01 00:00:00' + make_interval(mins => $4)) RETURNING id`,
      [JSON.stringify({ itemId: row.itemId, mediaItemId: String(row.itemId), media_item_id: row.itemId,
        source_library_id: row.library.libraryId, source_classification_id: String(row.historyId) }),
      row.pending ? 'pending' : 'completed', row.historyId, row.ordinal]))[0].id;
      tasks.push(taskId);
      const metadata = historyMetadata({ itemId: row.itemId, libraryId: row.library.libraryId, otherLibraryId: row.other.libraryId,
        policyId: row.library.policyId, otherPolicyId: row.other.policyId, serverId, historyId: row.historyId });
      metadata.stale_cleanup = { queue_task_id: String(taskId) };
      metadata.classification_details.outcome_link.replacement_task_id = taskId;
      metadata.retry_task_resolution = { task_id: String(taskId), replacement_classification_id: row.historyId };
      const question = { options: [{ library_id: row.library.libraryId, value: `library:${row.library.libraryId}` }],
        meta: { candidates: [{ library_id: row.library.libraryId, policy_id: row.library.policyId }], question_anchor_library_id: row.library.libraryId } };
      await client.query('UPDATE classification_history SET metadata = $2::jsonb, policy_question = $3::jsonb WHERE id = $1',
        [row.historyId, JSON.stringify(metadata), JSON.stringify(question)]);
      await client.query(`INSERT INTO classification_embeddings (classification_id, embedding_dims, provider, model, embedding)
        VALUES ($1, $2, 'synthetic', 'synthetic-embed', $3::vector)`, [row.historyId, EMBEDDING_DIMENSIONS, vector(row.ordinal, EMBEDDING_DIMENSIONS)]);
    }
    count('task_queue', tasks.length);
    count('classification_embeddings', history.length);

    for (const row of history.slice(0, 6)) {
      await client.query(`INSERT INTO error_log (level, module, message, metadata, classification_id)
        VALUES ('ERROR', 'rehearsal', 'synthetic error', $1::jsonb, $2)`,
      [JSON.stringify({ classificationId: row.historyId, libraryId: row.library.libraryId, mediaServerId: serverId }), row.historyId]);
    }
    count('error_log', 6);
    for (let index = 1; index <= 4; index += 1) {
      await client.query(`INSERT INTO inventory_description_vector_cache (projection_version, model_name, model_digest, dimensions, description_hash, embedding)
        VALUES ('synthetic.v1', 'synthetic-embed', $1, $2, $3, $4::vector)`,
      [hex('synthetic-model'), DESCRIPTION_DIMENSIONS, hex(`description-${index}`), vector(index, DESCRIPTION_DIMENSIONS)]);
    }
    count('inventory_description_vector_cache', 4);
    return written;
  });
}

async function tableCount(client, table) {
  return Number((await client.query(`SELECT count(*) AS count FROM ${table}`)).rows[0].count);
}

/**
 * Adds Discord deliveries, queue decision witnesses and retry lineage proofs to surfaces that
 * are empty, paired with the most recent History rows and queue tasks. Returns
 * `{ surface: { status: 'supplemented' | 'present' | 'no_parents', rows } }`.
 */
export async function supplementEmptySurfaces(pool) {
  return withTriggersDisabled(pool, async client => {
    const result = {};
    const historyRows = (await client.query(`SELECT id FROM classification_history WHERE status = 'completed' ORDER BY id DESC LIMIT ${SUPPLEMENT_ROWS}`)).rows.map(row => row.id);
    const taskRows = (await client.query(`SELECT id FROM task_queue ORDER BY id DESC LIMIT ${SUPPLEMENT_ROWS}`)).rows.map(row => row.id);
    const libraryRow = (await client.query('SELECT id FROM libraries ORDER BY id LIMIT 1')).rows[0]?.id ?? null;
    const pairs = historyRows.slice(0, Math.min(historyRows.length, taskRows.length)).map((historyId, index) => ({ historyId, taskId: taskRows[index] }));

    if (await tableCount(client, 'discord_notification_deliveries') > 0) {
      result.discord_notification_deliveries = { status: 'present', rows: 0 };
    } else if (historyRows.length === 0) {
      result.discord_notification_deliveries = { status: 'no_parents', rows: 0 };
    } else {
      await client.query(`INSERT INTO notification_config (type, enabled) VALUES ('discord', false) ON CONFLICT (type) DO NOTHING`);
      const configId = (await client.query(`SELECT id FROM notification_config WHERE type = 'discord'`)).rows[0].id;
      let outbox = 0;
      for (const [index, historyId] of historyRows.entries()) {
        const delivered = index % 3 !== 2;
        const nonce = `cf_${token(`nonce-${historyId}`, 22)}`;
        await client.query(`INSERT INTO discord_notification_deliveries (classification_id, nonce, bot_user_id, channel_id, notification_kind,
          state, message_id, correlation_version, attempt_count, config_fingerprint)
          VALUES ($1, $2, '100000000000000001', '200000000000000002', 'classification', $3, $4, 1, 1, $5)`,
        [historyId, nonce, delivered ? 'delivered' : 'sending', delivered ? `3000000000000000${String(index).padStart(2, '0')}` : null,
          hex(`discord-config-${configId}`)]);
        if (!delivered) {
          await client.query('INSERT INTO discord_delivery_outbox (nonce, config_id, body) VALUES ($1, $2, $3)',
            [nonce, configId, JSON.stringify({ content: 'Synthetic rehearsal message' })]);
          outbox += 1;
        }
      }
      result.discord_notification_deliveries = { status: 'supplemented', rows: historyRows.length };
      result.discord_delivery_outbox = { status: 'supplemented', rows: outbox };
    }

    if (await tableCount(client, 'classification_queue_decision_witnesses') > 0) {
      result.classification_queue_decision_witnesses = { status: 'present', rows: 0 };
    } else if (pairs.length === 0) {
      result.classification_queue_decision_witnesses = { status: 'no_parents', rows: 0 };
    } else {
      for (const { historyId, taskId } of pairs) {
        const witness = { version: 1, queueTaskId: taskId, outcome: { library: { id: libraryRow } } };
        await client.query(`INSERT INTO classification_queue_decision_witnesses (queue_task_id, classification_id, witness, fingerprint)
          VALUES ($1, $2, $3::jsonb, $4)`, [taskId, historyId, JSON.stringify(witness), hex(JSON.stringify(witness))]);
      }
      result.classification_queue_decision_witnesses = { status: 'supplemented', rows: pairs.length };
    }

    if (await tableCount(client, 'classification_retry_lineage_proofs') > 0) {
      result.classification_retry_lineage_proofs = { status: 'present', rows: 0 };
    } else if (pairs.length === 0) {
      result.classification_retry_lineage_proofs = { status: 'no_parents', rows: 0 };
    } else {
      for (const [index, { historyId, taskId }] of pairs.entries()) {
        const replaced = index % 2 === 0 && pairs.length > 1;
        const replacement = replaced ? pairs[(index + 1) % pairs.length].historyId : null;
        const { rows: [item] } = await client.query('SELECT media_type, tmdb_id FROM classification_history WHERE id = $1', [historyId]);
        // The shape prepareRetryLineageProof stores: the History and task IDs live in columns, not here.
        const proof = { version: 1, item: { mediaType: item.media_type, tmdb: item.tmdb_id, tvdb: null }, requests: [], webhooks: [] };
        await client.query(`INSERT INTO classification_retry_lineage_proofs (task_id, source_classification_id, evidence,
          replacement_classification_id, completed_claim_token) VALUES ($1, $2, $3::jsonb, $4, $5)`,
        [taskId, historyId, JSON.stringify(proof), replacement,
          replaced ? uuidFrom(`claim-${taskId}`) : null]);
      }
      result.classification_retry_lineage_proofs = { status: 'supplemented', rows: pairs.length };
    }
    return result;
  });
}
