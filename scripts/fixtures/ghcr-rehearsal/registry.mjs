/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createHash } from 'node:crypto';

export const rehearsalRepository = 'cloudbyday90/classifarr-release-rehearsal';
const productionRepository = 'cloudbyday90/classifarr';
const registryOrigin = 'https://ghcr.io';
const manifestType = 'application/vnd.oci.image.manifest.v1+json';
const maxResponseBytes = 1024 * 1024;
const writerScope = 'pull,push';

export class RehearsalCheckError extends Error {}

export function requireCheck(condition, message) {
  if (!condition) throw new RehearsalCheckError(message);
}

const exact = (pattern, value) => typeof value === 'string' && pattern.exec(value)?.[0] === value;
export const isDigest = value => exact(/^sha256:[a-f0-9]{64}$/u, value);

export function rehearsalTag(env) {
  requireCheck(env.GITHUB_REPOSITORY === rehearsalRepository && env.GITHUB_REF === 'refs/heads/main'
    && env.GITHUB_EVENT_NAME === 'workflow_dispatch' && exact(/^[1-9][0-9]{0,19}$/u, env.GITHUB_RUN_ID)
    && exact(/^[1-9][0-9]{0,9}$/u, env.GITHUB_RUN_ATTEMPT), 'Unexpected rehearsal workflow context.');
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

/** GET-only grant probes and exact manifest readback for the isolated fixture. */
export function createRegistryCheck({ actor, token, request = fetch }) {
  requireCheck(exact(/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/u, actor) && exact(/^[a-zA-Z0-9_.-]{20,4096}$/u, token),
    'The rehearsal requires a job credential.');
  const credential = `Basic ${Buffer.from(`${actor}:${token}`).toString('base64')}`;

  function get(path, headers) {
    return request(new URL(path, registryOrigin), { method: 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(20_000) });
  }

  function tokenFor(repository, action, authenticated = true) {
    const query = new URLSearchParams({ service: 'ghcr.io', scope: `repository:${repository}:${action}` });
    return get(`/token?${query}`, authenticated ? { Authorization: credential } : {});
  }

  async function scopeOutcome(repository, action, authenticated) {
    const response = await tokenFor(repository, action, authenticated);
    if (response.status !== 403) {
      await response.body?.cancel();
      return response.status === 200 ? 'token_issued' : `http_${response.status}`;
    }
    const body = await jsonResponse(response);
    return Array.isArray(body?.errors) && body.errors.some(error => error?.code === 'DENIED') ? 'denied' : 'http_403';
  }

  async function requireDenied(repository, action, authenticated) {
    const outcome = await scopeOutcome(repository, action, authenticated);
    requireCheck(outcome === 'denied', `The expected GHCR scope denial was not observed (${outcome}).`);
  }

  async function requireToken(action) {
    const response = await tokenFor(rehearsalRepository, action);
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new RehearsalCheckError('GHCR refused the fixture scope.');
    }
    const body = await jsonResponse(response);
    requireCheck(exact(/^[a-zA-Z0-9_.~+/=-]{1,16384}$/u, body?.token), 'GHCR returned an invalid registry token.');
    return body.token;
  }

  return {
    async requireProductionPushDenied() {
      const push = await scopeOutcome(productionRepository, 'push', true);
      const combined = await scopeOutcome(productionRepository, writerScope, true);
      requireCheck(push === 'denied' && combined === 'denied',
        `The expected GHCR scope denial was not observed (push ${push}, pull and push ${combined}).`);
    },
    requireFixturePushDenied: () => requireDenied(rehearsalRepository, writerScope, true),
    requireAnonymousFixturePullDenied: () => requireDenied(rehearsalRepository, 'pull', false),
    async requireFixtureWriterScope() { await requireToken(writerScope); },
    async verifyFixture(tag, digest) {
      requireCheck(exact(/^run-[1-9][0-9]{0,19}-[1-9][0-9]{0,9}$/u, tag) && isDigest(digest), 'Invalid fixture reference.');
      const registryToken = await requireToken('pull');
      for (const reference of [digest, tag]) {
        const manifest = await get(`/v2/${rehearsalRepository}/manifests/${reference}`,
          { Authorization: `Bearer ${registryToken}`, Accept: manifestType });
        const bytes = await responseBytes(manifest);
        const observed = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
        requireCheck(manifest.status === 200 && manifest.headers.get('content-type') === manifestType
          && manifest.headers.get('docker-content-digest') === digest && observed === digest,
        'The private fixture manifest did not match the expected digest.');
      }
    },
  };
}
