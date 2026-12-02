/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { releaseAliasClaim } from './releaseAliasAdmission.mjs';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { EXPECTED_RELEASE_REPOSITORY, PUBLISHED_IMAGE_REPOSITORIES } from './publishedDigestConsumerSmoke.mjs';

const schema = 'classifarr.release.alias-dispatch-journal.v1';
const dockerHub = PUBLISHED_IMAGE_REPOSITORIES.find(repository => repository.startsWith('docker.io/'));
const requestIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;

function pairedClaim(binding, ownerId) {
  const claim = releaseAliasClaim(binding, ownerId);
  requireReceipt(claim.target === `${dockerHub}:latest` && binding.publisherRepository === EXPECTED_RELEASE_REPOSITORY.toLowerCase(),
    'Expected the Classifarr release alias.');
  return claim;
}

function isTime(value) {
  return typeof value === 'string' && value.length === 24 && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString() === value;
}

function validSlot(slot) {
  return slot === null || (slot && isDeepStrictEqual(Object.keys(slot), ['requestId', 'startedAt', 'acknowledgedAt'])
    && typeof slot.requestId === 'string' && slot.requestId.length === 36 && requestIdPattern.test(slot.requestId)
    && isTime(slot.startedAt)
    && (slot.acknowledgedAt === null || (isTime(slot.acknowledgedAt) && slot.acknowledgedAt >= slot.startedAt)));
}

function parseRecord(raw, claim) {
  requireReceipt(typeof raw === 'string' && raw.length <= 4096, 'Malformed alias dispatch journal.');
  let state;
  try { state = JSON.parse(raw); } catch { throw new Error('Malformed alias dispatch journal.'); }
  requireReceipt(state?.schema === schema && isDeepStrictEqual(Object.keys(state), ['schema', 'claim', 'fencedAt', 'slots'])
    && isDeepStrictEqual(state.claim, claim) && (state.fencedAt === null || isTime(state.fencedAt))
    && state.slots && isDeepStrictEqual(Object.keys(state.slots), PUBLISHED_IMAGE_REPOSITORIES)
    && Object.values(state.slots).every(validSlot) && JSON.stringify(state) === raw, 'Malformed alias dispatch journal.');
  const requestIds = Object.values(state.slots).filter(slot => slot !== null).map(slot => slot.requestId);
  requireReceipt(new Set(requestIds).size === requestIds.length, 'Malformed alias dispatch journal.');
  return state;
}

function isDrained(state) {
  return state.fencedAt !== null && Object.values(state.slots).every(slot => slot === null || slot.acknowledgedAt !== null);
}

/** Check the enrolled record inside the same store transaction that releases admission. */
export function isReleaseAliasDispatchDrained(raw, claim) {
  return raw !== null && isDrained(parseRecord(raw, claim));
}

/** Encode the initial row for an atomic write with original admission. No enrollment is performed here. */
export function initialReleaseAliasDispatchRecord(binding, ownerId) {
  return JSON.stringify({ schema, claim: pairedClaim(binding, ownerId), fencedAt: null,
    slots: Object.fromEntries(PUBLISHED_IMAGE_REPOSITORIES.map(repository => [repository, null])) });
}

/** The store must provide authoritative reads and atomic exact compare-and-set. Methods may be asynchronous. */
export function createReleaseAliasDispatchJournal({ binding, ownerId, store, clock = () => new Date().toISOString() }) {
  const claim = pairedClaim(binding, ownerId);
  requireReceipt(typeof store?.read === 'function' && typeof store.compareAndSet === 'function',
    'Durable release alias dispatch storage is required.');

  function now() {
    const value = clock();
    requireReceipt(isTime(value), 'Expected an exact dispatch timestamp.');
    return value;
  }

  async function read() {
    const raw = await store.read(ownerId);
    return raw === null ? null : { raw, state: parseRecord(raw, claim) };
  }

  async function enrolled() {
    const current = await read();
    requireReceipt(current !== null, 'An originally enrolled dispatch journal is required.');
    return current;
  }

  async function updateTerminal(confirmed, nextState) {
    let current = await enrolled();
    // Two reservations, two acknowledgements and one fence are the only progress the row can make.
    for (let attempt = 0; attempt < 5; attempt++) {
      if (confirmed(current.state)) return;
      const next = JSON.stringify(nextState(current.state));
      try { await store.compareAndSet(ownerId, current.raw, next); } catch { /* Verify the persisted transition. */ }
      const observed = await enrolled();
      if (confirmed(observed.state)) return;
      requireReceipt(observed.raw !== current.raw, 'Alias dispatch journal write was not confirmed.');
      current = observed;
    }
    throw new Error('Alias dispatch journal write was not confirmed.');
  }

  return {
    async dispatch(repository, send) {
      requireReceipt(PUBLISHED_IMAGE_REPOSITORIES.includes(repository) && typeof send === 'function', 'Invalid alias dispatch.');
      const current = await enrolled();
      requireReceipt(current.state.fencedAt === null && current.state.slots[repository] === null,
        'Alias dispatch is fenced or already recorded.');
      const slot = { requestId: randomUUID(), startedAt: now(), acknowledgedAt: null };
      const next = JSON.stringify({ ...current.state, slots: { ...current.state.slots, [repository]: slot } });
      let won = false;
      try { won = await store.compareAndSet(ownerId, current.raw, next) === true; } catch { /* A lost reservation response cannot authorize a send. */ }
      requireReceipt(won && isDeepStrictEqual((await enrolled()).state.slots[repository], slot), 'Alias dispatch journal write was not confirmed.');

      let reply;
      try {
        reply = await send(Object.freeze({ claim, repository, tag: 'latest', digest: claim.digest, requestId: slot.requestId }));
      } catch {
        throw new Error('Alias dispatch outcome is unresolved.');
      }
      requireReceipt(reply?.status === 201 && reply.digest === claim.digest, 'Alias dispatch outcome is unresolved.');
      const acknowledgedAt = now();
      requireReceipt(acknowledgedAt >= slot.startedAt, 'Alias dispatch clock moved backwards.');
      const acknowledged = { ...slot, acknowledgedAt };
      await updateTerminal(state => isDeepStrictEqual(state.slots[repository], acknowledged), state => {
        requireReceipt(isDeepStrictEqual(state.slots[repository], slot), 'Alias dispatch reservation changed.');
        return { ...state, slots: { ...state.slots, [repository]: acknowledged } };
      });
    },

    fence() {
      return updateTerminal(state => state.fencedAt !== null, state => ({ ...state, fencedAt: now() }));
    },

    async readWriterDrain(expectedClaim) {
      if (!isDeepStrictEqual(expectedClaim, claim)) return null;
      const current = await read();
      if (!current || !isDrained(current.state)) return null;
      const verifiedAt = now();
      requireReceipt(current.state.fencedAt <= verifiedAt
        && Object.values(current.state.slots).every(slot => slot === null || slot.acknowledgedAt <= verifiedAt),
      'Alias drain evidence has a future timestamp.');
      return { claim, registries: PUBLISHED_IMAGE_REPOSITORIES.map(repository => ({ repository, dispatch: 'closed', pending: 0,
        verifiedAt, proofHash: `sha256:${createHash('sha256').update(`${schema}\0${repository}\0${current.raw}`).digest('hex')}`,
      })) };
    },
  };
}
