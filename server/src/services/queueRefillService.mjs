/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: licensed under GPL-3.0
 * See LICENSE file for details.
 */

import { normalizeMetadataList } from '../utils/metadataNormalization.mjs';
import { captureOrganizationMetadata } from '../utils/metadataOrganizations.mjs';
import { carryGenreIds } from '../utils/tmdbGenres.mjs';
import { canonicalMediaType } from './mediaIdentityValues.mjs';
import { INVENTORY_TMDB_RETRY_HOURS, readInventoryTmdbObservation } from './inventoryTmdbObservation.mjs';
import { readRefillCandidatePage } from './queueRefillCandidates.mjs';

export { REFILL_QUEUE_BATCH_LIMIT } from './queueRefillCandidates.mjs';

export class QueueRefillService {
    constructor(deps = {}) {
        this.db = deps.db;
        this.logger = deps.logger;
        this.enqueueTask = deps.enqueueTask || (async () => {});
        this.performanceReceiptRecorder = deps.performanceReceiptRecorder || null;
        this.wakeInventoryRecovery = deps.wakeInventoryRecovery || (async () => {});
        this.materializeHandoff = deps.materializeHandoff || (async () => null);
        this.now = deps.now || Date.now;
        this.refillCursor = null;
        // Most rounds skip titles whose saved TMDB record looks current. Only a full round finds damage inside a record
        // and records that an update no longer accepts. It runs after a start, then as often as a title may be retried.
        this.fullRound = true;
        this.nextFullRoundAt = 0;
        this.refillInFlight = null;
    }

    async _withCatch(label, fn) {
        try {
            return await fn();
        } catch (error) {
            this.logger.error(label, { error: error.message });
            throw error;
        }
    }

    async selectRefillCandidates() {
        if (this.refillCursor === null) this.fullRound = this.now() >= this.nextFullRoundAt;
        const page = await readRefillCandidatePage(this.db, this.refillCursor, this.performanceReceiptRecorder,
            { skipCurrent: !this.fullRound });
        this.refillCursor = page.cursor;
        if (this.fullRound && page.cursor === null) this.nextFullRoundAt = this.now() + INVENTORY_TMDB_RETRY_HOURS * 3600000;
        return page.rows;
    }

    buildMetadataEnrichmentPayload(item) {
        const mediaType = canonicalMediaType(item.media_type);
        if (!mediaType) return null;
        const metadata = item.metadata && typeof item.metadata === 'object' ? item.metadata : {};
        const observation = readInventoryTmdbObservation(item);

        return {
            ...captureOrganizationMetadata({ studio: item.studio }),
            title: item.title,
            year: item.year,
            overview: metadata.summary || '',
            genres: normalizeMetadataList(item.genres),
            ...carryGenreIds(observation),
            keywords: observation?.keywords || [],
            tags: normalizeMetadataList(item.tags),
            content_rating: item.content_rating,
            original_language: observation?.original_language ?? null,
            tmdb_id: item.tmdb_id,
            tvdb_id: item.tvdb_id,
            imdb_id: item.imdb_id,
            posterPath: metadata.posterPath || null,
            itemId: item.id,
            ...(item.inventory_tmdb_recovery_progress ? {
                inventory_recovery_case_id: item.inventory_tmdb_recovery_progress.case_id,
                inventory_recovery_generation: item.inventory_tmdb_recovery_progress.generation,
            } : {}),
            source_library_id: item.library_id,
            source_library_name: item.library_name,
            media: { media_type: mediaType },
            ...(item.needs_standard_enrichment === false ? { inventory_tmdb_only: true } : {}),
        };
    }

    async refillQueue() {
        if (this.refillInFlight) return this.refillInFlight;
        const checkpoint = [this.refillCursor, this.nextFullRoundAt];
        this.refillInFlight = this._withCatch('Error refilling queue', async () => {
            await this.wakeInventoryRecovery();
            const handoff = await this.materializeHandoff(item => this.buildMetadataEnrichmentPayload(item));
            if (handoff !== null) return handoff;
            const candidates = await this.selectRefillCandidates();

            if (candidates.length === 0) {
                this.logger.debug('Refill queue: No enrichment due in this inventory page');
                return { queued: 0 };
            }

            this.logger.info(`Refill queue: Found ${candidates.length} unanalyzed items. Queueing for metadata enrichment...`);
            let queuedCount = 0;

            for (const item of candidates) {
                const payload = this.buildMetadataEnrichmentPayload(item);
                if (!payload) continue;
                await this.enqueueTask('metadata_enrichment', payload, {
                    priority: 5,
                    source: 'gap_analysis',
                });
                queuedCount += 1;
            }

            return { queued: queuedCount };
        });
        try {
            return await this.refillInFlight;
        } catch (error) {
            [this.refillCursor, this.nextFullRoundAt] = checkpoint;
            throw error;
        } finally {
            this.refillInFlight = null;
        }
    }
}
