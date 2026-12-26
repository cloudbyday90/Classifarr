import { normalizeMetadataList } from '../utils/metadataNormalization.mjs';
import { captureOrganizationMetadata, mergeOrganizationMetadata } from '../utils/metadataOrganizations.mjs';
import { captureCatalogueMetadata, mergeGenreIds } from '../utils/catalogueMetadata.mjs';
import { matchText, normalizeText } from '../utils/evidenceTextMatch.mjs';
import { readRequestQuality } from '../utils/requestQuality.mjs';
import { detectContentCategories } from './contentCategoryDetector.mjs';
import { requireRequestIdentity } from './requestIdentityNormalization.mjs';

export function parseOverseerrPayload(payload) {
	const { mediaType: media_type, tmdbId, tvdbId } = requireRequestIdentity(payload);
	let requestedSeasons = payload.request?.seasons || payload.requested_seasons;
	if (typeof requestedSeasons === 'string') {
		try {
			requestedSeasons = JSON.parse(requestedSeasons);
		} catch (_error) {
			requestedSeasons = null;
		}
	}

	const title = payload.title || payload.subject || payload.media?.title || 'Unknown';
	const year = payload.year || payload.media?.year;
	const existingMetadata = {
		...captureOrganizationMetadata(payload),
		...captureCatalogueMetadata(payload),
		overview: payload.overview,
		genres: payload.genres,
		keywords: payload.keywords,
		content_rating: payload.content_rating,
		original_language: payload.original_language,
		retry_count: payload.retry_count,
		max_retries: payload.max_retries,
		retry_lineage: payload.retry_lineage,
		itemId: payload.itemId,
		source_library_id: payload.source_library_id,
		source_library_name: payload.source_library_name,
		requested_seasons: Array.isArray(requestedSeasons) ? requestedSeasons : null,
		include_specials: payload.include_specials === true,
		tvdb_id: tvdbId,
	};

	const taskId = payload.taskId;

	return { media_type, tmdbId, title, year, existingMetadata, taskId, requestQuality: readRequestQuality(payload) };
}

export function mightBeAnime(metadata) {
	return detectContentCategories(metadata).detections.some(({ type }) => type === 'anime');
}

/** An event type is a set of content categories, or a list of terms where no category exists for it. */
const EVENT_TYPES = Object.freeze({
	holiday: { categories: ['holiday', 'halloween'] },
	sports: { terms: ['nfl', 'nba', 'mlb', 'nhl', 'mls', 'fifa', 'super bowl', 'world series', 'olympics', 'championship', 'playoffs'] },
	ppv: { terms: ['ufc', 'mma', 'boxing', 'wwe', 'wrestling', 'wrestlemania', 'bellator', 'fight night', 'knockout'] },
	concert: { categories: ['concert'] },
	standup: { categories: ['standup'] },
	awards: { terms: ['oscars', 'academy awards', 'emmys', 'golden globes', 'grammys', 'tony awards', 'bafta', 'red carpet'] },
});

export function detectEventTypesFromMetadata(metadata) {
	const categories = new Set(detectContentCategories(metadata).detections.map(({ type }) => type));
	const texts = [
		metadata.title,
		metadata.overview,
		...normalizeMetadataList(metadata.keywords),
		...normalizeMetadataList(metadata.genres),
	].map(normalizeText);

	return Object.entries(EVENT_TYPES)
		.filter(([, { categories: wanted = [], terms = [] }]) => (
			wanted.some((type) => categories.has(type)) || terms.some((term) => texts.some((text) => matchText(text, term)))
		))
		.map(([eventType]) => eventType);
}

export function mergeMetadataForRecheck(originalMetadata, enrichedMetadata) {
	if (!enrichedMetadata) {
		return { ...originalMetadata };
	}

	const merged = { ...originalMetadata };
	const getTrimmedLength = (value) => (typeof value === 'string' ? value.trim().length : 0);

	const shouldReplaceList = (key) => {
		const incomingList = normalizeMetadataList(enrichedMetadata[key]);
		if (incomingList.length === 0) {
			return false;
		}
		const currentList = normalizeMetadataList(merged[key]);
		if (currentList.length === 0) {
			return true;
		}
		return incomingList.length > currentList.length;
	};

	const shouldReplaceNamedObject = (key) => {
		const currentLength = getTrimmedLength(merged[key]?.name);
		const incomingLength = getTrimmedLength(enrichedMetadata[key]?.name);
		if (incomingLength === 0) {
			return false;
		}
		if (currentLength === 0) {
			return true;
		}
		return incomingLength > currentLength;
	};

	const shouldReplaceString = (key) => {
		const currentLength = getTrimmedLength(merged[key]);
		const incomingLength = getTrimmedLength(enrichedMetadata[key]);
		if (incomingLength === 0) {
			return false;
		}
		if (currentLength === 0) {
			return true;
		}
		if (key === 'overview') {
			return incomingLength > currentLength && (currentLength < 40 || incomingLength - currentLength >= 20);
		}
		return incomingLength > currentLength;
	};

	if (shouldReplaceList('genres')) {
		merged.genres = enrichedMetadata.genres;
	}
	Object.assign(merged, mergeGenreIds(originalMetadata, enrichedMetadata));
	if (shouldReplaceList('keywords')) {
		merged.keywords = enrichedMetadata.keywords;
	}
	if (shouldReplaceNamedObject('belongs_to_collection')) {
		merged.belongs_to_collection = enrichedMetadata.belongs_to_collection;
	}
	Object.assign(merged, mergeOrganizationMetadata(originalMetadata, enrichedMetadata));
	if (shouldReplaceList('cast')) {
		merged.cast = enrichedMetadata.cast;
	}
	if (shouldReplaceString('original_title')) {
		merged.original_title = enrichedMetadata.original_title;
	}
	if (shouldReplaceString('overview')) {
		merged.overview = enrichedMetadata.overview;
	}

	return merged;
}
