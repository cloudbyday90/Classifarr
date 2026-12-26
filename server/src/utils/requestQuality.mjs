/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/** What a request asks for. `unknown` is not `standard`: a rule that depends on the quality asks instead. */
export const REQUEST_QUALITY_IDS = Object.freeze({ UHD: '4k', STANDARD: 'standard', UNKNOWN: 'unknown' });

/**
 * The texts that Overseerr, Jellyseerr and Seerr write for a request, in their files server/entity/MediaRequest.ts and
 * server/subscriber/MediaRequestSubscriber.ts. They write them in English whatever language is set, and nothing else
 * in their webhook says what the request is for: `status4k` is about the title, not about the request. Any other text
 * may have dropped or renamed the word "4K", so it says nothing.
 */
const REQUEST_EVENT = new RegExp('^(?:New (4K )?(?:Movie|Series) Request|(4K )?(?:Movie|Series) Request ' +
  '(?:Approved|Declined|Failed|Automatically Approved|Automatically Submitted|Now Available))$');

/** @returns {'4k' | 'standard' | 'unknown'} from a webhook, or from a payload that was built from a saved request */
export function readRequestQuality(payload) {
  if (Object.values(REQUEST_QUALITY_IDS).includes(payload.request_quality)) return payload.request_quality;
  if ([payload.request?.is4k, payload.is_4k].some(flag => flag === true || flag === 'true')) return REQUEST_QUALITY_IDS.UHD;
  const event = typeof payload.event === 'string' ? REQUEST_EVENT.exec(payload.event.trim()) : null;
  if (!event) return REQUEST_QUALITY_IDS.UNKNOWN;
  return event[1] || event[2] ? REQUEST_QUALITY_IDS.UHD : REQUEST_QUALITY_IDS.STANDARD;
}

/** Keeps the quality of a saved request in the payload that runs it again. Adds nothing when it is not known. */
export function captureRequestQuality(metadata) {
  const quality = metadata?.request?.quality;
  return [REQUEST_QUALITY_IDS.UHD, REQUEST_QUALITY_IDS.STANDARD].includes(quality) ? { request_quality: quality } : {};
}
