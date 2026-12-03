/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { isFixturePackageId, parseFixturePackage } from './fixture-package.mjs';
import { isRehearsalToken, RehearsalCheckError, rehearsalRepository, rehearsalRepositoryId, requireCheck } from './registry.mjs';

const metadataLimit = 64 * 1024;

async function readMetadata(response) {
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new RehearsalCheckError(`GitHub package metadata was unavailable (HTTP ${response.status}).`);
  }
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (!['application/json', 'application/vnd.github+json'].includes(type)) {
    await response.body?.cancel();
    throw new RehearsalCheckError('GitHub returned an invalid package metadata media type.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    requireCheck(size <= metadataLimit, 'GitHub package metadata exceeded its limit.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks)); } catch { throw new RehearsalCheckError('GitHub returned invalid package metadata JSON.'); }
}

async function readReviewedFixtureMetadata({ fixturePackage, packageId, token, request = fetch }) {
  const identity = parseFixturePackage(fixturePackage);
  requireCheck(identity && isFixturePackageId(packageId), 'Invalid reviewed GitHub package identity.');
  requireCheck(isRehearsalToken(token), 'The rehearsal requires a job credential.');
  const url = new URL(`/user/packages/container/${identity.name}`, 'https://api.github.com');
  const metadata = await readMetadata(await request(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2026-03-10' },
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  }));
  requireCheck(Number.isSafeInteger(metadata?.id) && String(metadata.id) === packageId && metadata.name === identity.name
    && metadata.package_type === 'container' && metadata.owner?.id === 56266760 && metadata.owner.login === 'cloudbyday90'
    && metadata.visibility === 'private', 'GitHub package metadata did not match the reviewed private fixture.');
  return metadata;
}

/** Provider metadata is independent of the separately reviewed Actions roles. */
export async function verifyFixtureMetadata(options) {
  const metadata = await readReviewedFixtureMetadata(options);
  requireCheck(metadata.repository === undefined || metadata.repository === null, 'GitHub reported a repository link on the private fixture.');
  return { packageId: options.packageId, sourceLink: metadata.repository === null ? 'explicit_null' : 'not_reported' };
}

export async function verifySignerLinkedFixtureMetadata(options) {
  const { repository } = await readReviewedFixtureMetadata(options);
  requireCheck(Number.isSafeInteger(repository?.id) && String(repository.id) === rehearsalRepositoryId
    && repository.full_name === rehearsalRepository, 'GitHub did not report the reviewed signer as the fixture repository source.');
  return { packageId: options.packageId, sourceRepositoryId: rehearsalRepositoryId, sourceRepository: rehearsalRepository };
}
