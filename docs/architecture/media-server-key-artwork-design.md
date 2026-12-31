# Media server key in artwork addresses

## Problem

A library sync saves an artwork address for each title. The address contained the access key of the Plex, Emby or
Jellyfin server as a parameter. With that key, anyone who can reach the media server can use it like Classifarr does.

The address was copied from the title into other places:

| Place | Filled by |
|---|---|
| `media_server_items.metadata.posterPath` | library sync, every title |
| `task_queue.payload.posterPath` | enrichment tasks |
| `classification_history.metadata.posterPath` | history entry of an enriched title |
| `policy_feedback_log.item_metadata.posterPath` | a correction or confirmation of such an entry |
| `classification_embeddings.image_embedding_source_url` | picture matching, off by default |

These replies return saved details as they are:

| Reply | Who can call it |
|---|---|
| `GET /api/media-sync/items/:libraryId`, `GET /api/media-sync/lookup/:tmdbId`, `POST /api/libraries/:id/rules/preview`, `GET /api/queue/pending`, `GET /api/queue/failed` | every signed-in user and every API key, also a read-only one |
| `GET /api/system/logs`, `GET /api/suggestions/:id` | every signed-in user |

With picture matching on, Voyage and the separate picture service received the address with the key. Vertex and Cohere
received picture data instead.

## Decision

1. **The address is built without the key.** The functions that build it no longer take the key, so it cannot return by
   accident. The path of a media server behind a sub-path stays in the address.
2. **Saved addresses are cleaned once.** A post-upgrade task runs before the app accepts requests. It goes through the
   five places in pages of 500 entries and cuts out only the key: other parameters and all other details stay as they
   are, and entries without a key are not written. For pictures, the hash of the address is recalculated too, so a
   known picture is not sent again.
3. **A notice appears only when a key was found.** It says when and how to replace the key. The log has the number of
   cleaned entries.
4. **Connecting to the same Emby or Jellyfin server again updates its entry**, as it already did for Plex. It used to
   fail, so an operator who removed the old key could not enter a new one.
5. **Picture matching leaves out Plex artwork.** Plex gives it out only with the key. Every download would fail, and
   repeated failures there also pause the comparison of descriptions. TMDB pictures are used as before. So is
   artwork of Emby and Jellyfin, which normally give it out without a key. That is from reports, not tried here.
6. **Discord messages leave the address out.** No path was found that brings it into a message, but the list of details
   shows everything that is not excluded.

There is no new setting and no migration, and replies keep their form.

## Why this way

- **A post-upgrade task instead of a migration.** Migrations have to finish within a fixed time at startup. The clean-up
  grows with the size of the libraries.
- **Pages without a saved position.** After an interruption the task starts again. Cleaned entries no longer match, so
  a second pass is quick. The notice is committed together with the first cleaned page, so it is written once and an
  interruption cannot lose it.
- **Libraries are not marked as changed.** The address is not part of what the inventory revision covers, so profiles
  are not recalculated.
- **Restored databases.** A full copy of an older database contains its own list of finished tasks, without this one.
  The next start therefore cleans it again. A settings backup contains no titles, history or corrections.

On made-up data in memory, 100,000 titles took 12.4 seconds and 100,000 history entries 10.0 seconds. The longest page
took 0.32 seconds. A second pass over the titles took 0.9 seconds. A real disk is slower.

## What it cannot do

It cannot undo what someone has already read. The old key stays valid until it is removed at the media server, so a new
key alone is not enough. The notice and the changelog say when this is needed. The old key is
removed first: a new sign-in can share its entry at the media server with the old one, and removing it later would end
both.

The key itself stays in `media_server.api_key`, because Classifarr needs it, and in backups of that table. Encrypting it
concerns all stored keys and is a separate decision.

## Tests

- `artwork-address-secrecy.test.mjs` syncs libraries from a local stand-in for each server type, runs a title through the
  queue, history and a correction, and then searches every text and JSON column of every table. Only
  `media_server.api_key` may contain the key. It also calls the replies for titles, the queue and the log as a user, an
  administrator and a read-only API key. With the old address code it names four places and 17 replies for each server type.
- `artwork-address-key-cleanup.test.mjs` covers the five places, an interruption, a second run, entries that must stay the
  same, the inventory state, the picture hash, the notice, and a database that was put back.
- `media-server-reconnect.test.mjs` connects to the same and to another Emby and Jellyfin server.
- The adapter tests cover addresses with and without a sub-path.
