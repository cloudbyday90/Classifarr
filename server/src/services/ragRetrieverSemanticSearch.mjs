import * as db from '../config/database.mjs';
import { assertHeldOutSemanticStudyMember } from './heldOutSemanticStudyScope.mjs';
import { embeddingRouter } from './embeddingRouter.mjs';
import { embeddingService } from './embeddingService.mjs';
import { imageEmbeddingProvider } from './imageEmbeddingProvider.mjs';
import { createLogger } from '../utils/logger.mjs';
import { executeSemanticVectorSearch, mapSearchResults } from './ragRetrieverQuery.mjs';
import { resolveRetrievalIdentity } from './ragRetrieverIdentity.mjs';
import { isProviderBusyError, isProviderPreemptedError } from './embeddingServiceErrors.mjs';
import { checkAbort } from '../utils/abortUtils.mjs';
import { formatVectorString } from '../utils/embeddingUtils.mjs';
import { resolvePgvectorCandidateLimit, resolvePgvectorRecallTuning } from './pgvectorRecallTuning.mjs';

const logger = createLogger('RAGRetriever');

export async function semanticSearch(metadata, limit, options, { buildRetrievalText, getEmbeddingCount, hasMinimumCached }) {
  if (options.heldOutScope !== undefined) assertHeldOutSemanticStudyMember(options.heldOutScope, metadata);
  const signal = options.signal || null;

  try {
    checkAbort(signal, 'semantic search');

    const pass = options.pass || 'pass1';
    const applyThreshold = options.applyThreshold !== false;
    const expansionOptions = options.expansionOptions || {};
    const recallTuning = resolvePgvectorRecallTuning({
      efSearch: options.efSearch,
      candidateSearch: options.candidateSearch === true,
    });

    const enabled = await embeddingRouter.isEnabled();
    checkAbort(signal, 'semantic search');
    if (!enabled) {
      logger.info('RAG search skipped - RAG is disabled', { title: metadata.title });
      return [];
    }

    checkAbort(signal, 'semantic search');

    const config = await embeddingRouter.getConfig();
    const embeddingCount = await getEmbeddingCount();
    const threshold = config?.rag_similarity_threshold || 0.70;
    let textWeight = Number(config?.rag_text_weight ?? 0.70);
    let imageWeight = Number(config?.rag_image_weight ?? 0.30);
    if (!Number.isFinite(textWeight)) textWeight = 0.70;
    if (!Number.isFinite(imageWeight)) imageWeight = 0.30;
    textWeight = Math.max(0, textWeight);
    imageWeight = Math.max(0, imageWeight);
    const imageConfig = await imageEmbeddingProvider.getConfig();
    const imageMode = imageConfig?.image_embedding_provider_mode || 'disabled';
    const imageConfigured = imageEmbeddingProvider.isConfigured(imageConfig);
    if (imageMode === 'disabled' || !imageConfigured || options.heldOutScope !== undefined) {
      imageWeight = 0;
    }
    const weightSum = textWeight + imageWeight;
    if (weightSum > 0) {
      textWeight /= weightSum;
      imageWeight /= weightSum;
    } else {
      textWeight = 1;
      imageWeight = 0;
    }
    const minRequired = config?.rag_min_history_count || 50;

    const hasMinimum = await hasMinimumCached();
    checkAbort(signal, 'semantic search');
    if (!hasMinimum) {
      logger.info('RAG search skipped - not enough embeddings', {
        title: metadata.title,
        embeddingCount,
        minimumRequired: minRequired,
      });
      return [];
    }

    checkAbort(signal, 'semantic search');

    logger.info('RAG search initiated', {
      title: metadata.title,
      threshold,
      limit,
      embeddingCount,
      pass,
      applyThreshold,
      pgvector: {
        efSearch: recallTuning.efSearch,
        iterativeScan: recallTuning.iterativeScan,
        candidateSearch: recallTuning.candidateSearch,
      },
    });

    const text = buildRetrievalText(metadata, {
      pass,
      useExpandedQuery: options.useExpandedQuery === true || pass !== 'pass1',
      identifierCaps: expansionOptions.identifierCaps,
      aliasEnabled: expansionOptions.aliasEnabled,
      aliasMaxTerms: expansionOptions.aliasMaxTerms,
      aliasMinTokenLength: expansionOptions.aliasMinTokenLength,
    });
    const queryResult = await embeddingRouter.embed(text, { signal });
    if (options.heldOutScope !== undefined && queryResult?.fallback === true) {
      throw new Error('held_out_embedding_fallback_rejected');
    }

    checkAbort(signal, 'semantic search');

    const vectorString = formatVectorString(queryResult.embedding);

    let imageVectorString = null;
    const posterUrl = embeddingService.resolvePosterUrl(metadata);
    if (posterUrl && imageWeight > 0) {
      try {
        const imageResult = await imageEmbeddingProvider.embedImageFromUrl(posterUrl, {}, { signal });
        checkAbort(signal, 'semantic search');
        if (imageResult?.embedding?.length) {
          imageVectorString = formatVectorString(imageResult.embedding);
        }
      } catch (imageError) {
        checkAbort(signal, 'semantic search');
        if (imageError.name === 'AbortError') throw imageError;
        logger.debug('Image embedding skipped', { error: imageError.message });
      }
    }

    checkAbort(signal, 'semantic search');

    const candidateLimit = resolvePgvectorCandidateLimit(limit, recallTuning);

    const result = await executeSemanticVectorSearch(db, {
      vectorString,
      imageVectorString,
      textWeight,
      imageWeight,
      candidateLimit,
      limit,
      recallTuning,
      heldOutScope: options.heldOutScope,
      identity: resolveRetrievalIdentity(metadata),
      signal,
    });

    checkAbort(signal, 'semantic search');

    const { matches, allBelowThreshold } = mapSearchResults(result.rows, {
      textWeight,
      imageWeight,
      threshold,
      applyThreshold,
    });

    if (allBelowThreshold) {
      logger.info('RAG results below threshold', {
        title: metadata.title,
        topSimilarity: result.rows[0]?.combined_similarity || 0,
        threshold,
        totalResults: result.rows.length,
      });
      return [];
    }

    if (matches.length === 0) {
      logger.info('RAG search returned no results', {
        title: metadata.title,
        embeddingCount,
      });
      return [];
    }

    logger.info('RAG search completed successfully', {
      title: metadata.title,
      matches: matches.length,
      topSimilarity: matches[0]?.similarity || 0,
      threshold,
      pass,
      applyThreshold,
      candidateLimit,
      pgvector: {
        efSearch: recallTuning.efSearch,
        iterativeScan: recallTuning.iterativeScan,
        candidateSearch: recallTuning.candidateSearch,
      },
    });

    return matches;
  } catch (error) {
    checkAbort(signal, 'semantic search');
    if (error.name === 'AbortError') {
      throw error;
    }
    if (isProviderPreemptedError(error)) {
      logger.info('Semantic search skipped - embedding preempted by high-priority classification request', {
        title: metadata.title,
        pass: options.pass || 'pass1',
      });
      if (options.throwOnError === true) {
        throw error;
      }
      return [];
    }
    if (isProviderBusyError(error)) {
      logger.info('Semantic search skipped - embedding provider busy', {
        title: metadata.title,
        pass: options.pass || 'pass1',
        code: error?.code || null,
      });
      if (options.throwOnError === true) {
        throw error;
      }
      return [];
    }
    logger.error('Semantic search failed', {
      title: metadata.title,
      error: error.message,
    });
    if (options.throwOnError === true) {
      throw error;
    }
    return [];
  }
}
