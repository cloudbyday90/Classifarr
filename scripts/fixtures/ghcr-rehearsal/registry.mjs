/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createHash } from 'node:crypto';
import { parseFixturePackage } from './fixture-package.mjs';

export const rehearsalRepository = 'cloudbyday90/classifarr-release-rehearsal';
export const rehearsalRepositoryId = '1481208656';
const registryOrigin = 'https://ghcr.io';
const manifestTypes = ['application/vnd.oci.image.manifest.v1+json', 'application/vnd.docker.distribution.manifest.v2+json'];
const maxResponseBytes = 1024 * 1024;
const writerScope = 'pull,push';

export class RehearsalCheckError extends Error {}

export function requireCheck(condition, message) {
  if (!condition) throw new RehearsalCheckError(message);
}

const exact = (pattern, value) => typeof value === 'string' && pattern.exec(value)?.[0] === value;
export const isDigest = value => exact(/^sha256:[a-f0-9]{64}$/u, value);
export const isRehearsalToken = value => exact(/^[a-zA-Z0-9_.-]{20,4096}$/u, value);

export function requireRehearsalContext(env, workflow) {
  requireCheck(env.GITHUB_REPOSITORY === rehearsalRepository && env.GITHUB_REPOSITORY_ID === rehearsalRepositoryId
    && env.GITHUB_ACTOR_ID === '56266760' && env.GITHUB_TRIGGERING_ACTOR === 'cloudbyday90'
    && env.GITHUB_REF === 'refs/heads/main' && env.RUNNER_ENVIRONMENT === 'github-hosted'
    && env.GITHUB_WORKFLOW_REF === `${rehearsalRepository}/.github/workflows/${workflow}@refs/heads/main`
    && exact(/^[a-f0-9]{40}$/u, env.GITHUB_SHA) && env.GITHUB_WORKFLOW_SHA === env.GITHUB_SHA
    && env.GITHUB_EVENT_NAME === 'workflow_dispatch' && exact(/^[1-9][0-9]{0,19}$/u, env.GITHUB_RUN_ID)
    && exact(/^[1-9][0-9]{0,9}$/u, env.GITHUB_RUN_ATTEMPT), 'Unexpected rehearsal workflow context.');
}

export function rehearsalTag(env) {
  requireRehearsalContext(env, 'qualify-ghcr.yml');
  return `run-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}`;
}

async function responseBytes(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    requireCheck(size <= maxResponseBytes, 'Registry response exceeded its limit.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function jsonResponse(response) {
  const bytes = await responseBytes(response);
  try { return JSON.parse(bytes); } catch { throw new RehearsalCheckError('Registry returned invalid JSON.'); }
}

async function denied(response) {
  if (![401, 403].includes(response.status)) return false;
  const body = await jsonResponse(response);
  return Array.isArray(body?.errors) && body.errors.some(error => ['DENIED', 'UNAUTHORIZED'].includes(error?.code));
}

function bearerChallengeError(header) {
  const params = /^Bearer[ \t]+(.+)$/iu.exec(header)?.[1];
  if (!params) return 'unrecognized';
  const authParam = /([\w-]+)\s*=\s*("(?:[^"\\]|\\.)*"|[\w.-]+)/gyu;
  const seen = new Map();
  let offset = 0;
  while (offset < params.length) {
    authParam.lastIndex = offset;
    const match = authParam.exec(params);
    const name = match?.[1].toLowerCase();
    if (!name || seen.has(name)) return 'unrecognized';
    seen.set(name, match[2].replace(/^"|"$/gu, ''));
    offset = authParam.lastIndex;
    if (offset === params.length) break;
    const separator = /^[ \t]*,[ \t]*(?=\S)/u.exec(params.slice(offset));
    if (!separator) return 'unrecognized';
    offset += separator[0].length;
  }
  return seen.get('error');
}

async function explicitlyDenied(response) {
  if (![401, 403].includes(response.status)) return false;
  const header = response.headers.get('www-authenticate');
  const challenge = header ? bearerChallengeError(header) : undefined;
  const body = await responseBytes(response);
  if (challenge !== undefined && challenge !== 'insufficient_scope') return false;
  if (!body.length) return challenge === 'insufficient_scope';
  let errors;
  try { ({ errors } = JSON.parse(body) ?? {}); } catch { return false; }
  if (!Array.isArray(errors) || errors.length === 0) return false;
  return errors.every(error => error?.code === 'DENIED'
    || (challenge === 'insufficient_scope' && error?.code === 'UNAUTHORIZED'));
}

function uploadCancellation(response, uploadPath) {
  const location = response.headers.get('location');
  const session = response.headers.get('docker-upload-uuid');
  if (!location || location.length > 4096 || !exact(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u, session)) return null;
  const url = URL.parse(location, registryOrigin);
  if (url?.origin !== registryOrigin || url.username || url.password || url.hash
    || url.pathname !== `${uploadPath}${session}`) return null;
  const params = [...url.searchParams];
  return params.length === 0 || (params.length === 1 && params[0][0] === '_state' && params[0][1]) ? url : null;
}

/** Exact readback and an empty upload denial probe on the reviewed test package. */
export function createRegistryCheck({ fixturePackage, actor, token, request = fetch }) {
  const identity = parseFixturePackage(fixturePackage);
  requireCheck(identity, 'Invalid GHCR fixture package.');
  const { repository } = identity;
  const uploadPath = `/v2/${repository}/blobs/uploads/`;
  requireCheck(exact(/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/u, actor) && isRehearsalToken(token),
    'The rehearsal requires a job credential.');
  const credential = `Basic ${Buffer.from(`${actor}:${token}`).toString('base64')}`;

  function exchange(path, headers, method = 'GET') {
    return request(new URL(path, registryOrigin), { method, headers, redirect: 'error', signal: AbortSignal.timeout(20_000) });
  }

  function tokenFor(action, authenticated = true) {
    const query = new URLSearchParams({ service: 'ghcr.io', scope: `repository:${repository}:${action}` });
    return exchange(`/token?${query}`, authenticated ? { Authorization: credential } : {});
  }

  async function readToken(response) {
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new RehearsalCheckError(`GHCR refused the fixture scope (HTTP ${response.status}).`);
    }
    const body = await jsonResponse(response);
    requireCheck(exact(/^[a-zA-Z0-9_.~+/=-]{1,16384}$/u, body?.token), 'GHCR returned an invalid registry token.');
    return body.token;
  }

  function manifest(reference, registryToken) {
    return exchange(`/v2/${repository}/manifests/${reference}`,
      { Authorization: `Bearer ${registryToken}`, Accept: manifestTypes.join(', ') });
  }

  async function readManifestDigest(reference, registryToken) {
    const response = await manifest(reference, registryToken);
    const bytes = await responseBytes(response);
    const observed = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
    requireCheck(response.status === 200 && manifestTypes.includes(response.headers.get('content-type'))
      && response.headers.get('docker-content-digest') === observed,
    `The private fixture manifest did not match the expected digest (HTTP ${response.status}).`);
    return observed;
  }

  async function verifyManifest(reference, digest, registryToken) {
    requireCheck(await readManifestDigest(reference, registryToken) === digest,
      'The private fixture manifest did not match the expected digest.');
  }

  async function requireReaderUploadDenied(digest, accessDenied = denied) {
    const lease = await tokenFor(writerScope);
    if (await accessDenied(lease)) return 'scope_denied';
    const registryToken = await readToken(lease);
    await verifyManifest(digest, digest, registryToken);
    const headers = { Authorization: `Bearer ${registryToken}` };
    let response;
    try {
      response = await exchange(uploadPath, { ...headers, 'Content-Length': '0' }, 'POST');
      if (await accessDenied(response)) return 'upload_denied';
    } catch {
      throw new RehearsalCheckError('Reader upload denial was not verified. Empty upload session status is unknown.');
    }
    await response.body?.cancel().catch(() => {});
    requireCheck(response.status === 202,
      `Reader upload denial was not verified (HTTP ${response.status}). Empty upload session status is unknown.`);
    const location = uploadCancellation(response, uploadPath);
    requireCheck(location, 'Reader opened an empty upload session. The cancellation location was not accepted.');
    let cancellation;
    try {
      cancellation = await exchange(location, headers, 'DELETE');
    } catch {
      throw new RehearsalCheckError('Reader opened an empty upload session. Cancellation could not be confirmed.');
    }
    await cancellation.body?.cancel().catch(() => {});
    const outcome = cancellation.status === 204 ? 'cancellation confirmed' : `cancellation unconfirmed (HTTP ${cancellation.status})`;
    throw new RehearsalCheckError(`Reader opened an empty upload session. ${outcome}.`);
  }

  async function requireAnonymousPullDenied(digest) {
    const lease = await tokenFor('pull', false);
    if (await denied(lease)) return;
    const response = await manifest(digest, await readToken(lease));
    if (await denied(response)) return;
    await response.body?.cancel();
    throw new RehearsalCheckError(`Anonymous pull denial was not verified (HTTP ${response.status}).`);
  }

  async function verifyFixtureManifests(tag, digest) {
    requireCheck(exact(/^run-[1-9][0-9]{0,19}-[1-9][0-9]{0,9}$/u, tag) && isDigest(digest), 'Invalid fixture reference.');
    const registryToken = await readToken(await tokenFor('pull'));
    await verifyManifest(digest, digest, registryToken);
    await verifyManifest(tag, digest, registryToken);
  }

  return {
    async requireFixtureWriterScope() { await readToken(await tokenFor(writerScope)); },
    async verifyBootstrapBaseline(tag) {
      requireCheck(exact(/^bootstrap-[1-9][0-9]{0,19}$/u, tag), 'Invalid fixture bootstrap tag.');
      const registryToken = await readToken(await tokenFor('pull'));
      const digest = await readManifestDigest(tag, registryToken);
      await verifyManifest(digest, digest, registryToken);
      await requireAnonymousPullDenied(digest);
      return digest;
    },
    async verifyPrivateBaseline(digest) {
      requireCheck(isDigest(digest), 'Invalid private fixture baseline.');
      await verifyManifest(digest, digest, await readToken(await tokenFor('pull')));
      await requireAnonymousPullDenied(digest);
    },
    async verifyPublishedFixture(tag, digest) {
      await verifyFixtureManifests(tag, digest);
      await requireAnonymousPullDenied(digest);
    },
    async verifyPublishedFixtureUploadDenial(tag, digest) {
      await verifyFixtureManifests(tag, digest);
      await requireAnonymousPullDenied(digest);
      return requireReaderUploadDenied(digest, explicitlyDenied);
    },
    async verifyFixture(tag, digest) {
      await verifyFixtureManifests(tag, digest);
      const readerPush = await requireReaderUploadDenied(digest);
      await requireAnonymousPullDenied(digest);
      return { readerPush, anonymousPull: 'denied' };
    },
  };
}
