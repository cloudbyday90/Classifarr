/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { registryCommand } from './registryCommand.mjs';
import { createStagedCopyPredicate, isHostedBundleRepository, matchesStagedCopyPredicate,
  stagedCopyPredicateType } from './stagedCopyAttestation.mjs';

const buildPredicateType = 'https://slsa.dev/provenance/v1';
const statementType = 'https://in-toto.io/Statement/v1';
const issuer = 'https://token.actions.githubusercontent.com';
const limit = 12;
const maxBytes = 1024 * 1024;
const idPattern = /^[1-9][0-9]{0,19}$/u;
const repoPattern = /^[a-zA-Z0-9][a-zA-Z0-9-]*\/[a-zA-Z0-9][a-zA-Z0-9_.-]*$/u;
const workflowPattern = /^[a-zA-Z0-9][a-zA-Z0-9-]*\/[a-zA-Z0-9][a-zA-Z0-9_.-]*\/\.github\/workflows\/[a-zA-Z0-9][a-zA-Z0-9_.-]*\.ya?ml$/u;
const revisionPattern = /^[a-f0-9]{40}$/u;
const digestPattern = /^sha256:[a-f0-9]{64}$/u;
const refPattern = /^refs\/(?:heads|tags)\/[a-zA-Z0-9][a-zA-Z0-9._/-]*$/u;

function exact(value, pattern, max = 256) {
  return typeof value === 'string' && value.length <= max && pattern.exec(value)?.[0] === value;
}

function validatePolicy(policy) {
  requireReceipt(policy && isHostedBundleRepository(policy.registryRepository)
    && exact(policy.digest, digestPattern) && exact(policy.sourceRepository, repoPattern)
    && exact(policy.sourceRepositoryId, idPattern) && exact(policy.sourceRevision, revisionPattern)
    && exact(policy.signerWorkflow, workflowPattern) && exact(policy.signerRevision, revisionPattern)
    && exact(policy.signerRef, refPattern)
    && exact(policy.sourceRef, refPattern) && exact(policy.runId, idPattern) && exact(policy.runAttempt, idPattern),
  'An exact registry bundle verification policy is required.');
}

function verifiedStatements(raw, predicateType) {
  requireReceipt(typeof raw === 'string' && Buffer.byteLength(raw) <= maxBytes, 'Invalid registry bundle verifier output.');
  let entries;
  try { entries = JSON.parse(raw); } catch { throw new Error('Invalid registry bundle verifier output.'); }
  requireReceipt(Array.isArray(entries) && entries.length > 0 && entries.length <= limit, 'Invalid registry bundle verifier output.');
  return entries.map(entry => {
    const statement = entry?.verificationResult?.statement;
    const certificate = entry?.verificationResult?.signature?.certificate;
    requireReceipt(statement?._type === statementType && statement.predicateType === predicateType
      && Array.isArray(statement.subject) && statement.subject.length === 1
      && typeof statement.subject[0]?.name === 'string' && exact(statement.subject[0]?.digest?.sha256, /^[a-f0-9]{64}$/u)
      && certificate && typeof certificate === 'object', 'Invalid registry bundle verifier output.');
    return { subject: statement.subject[0], certificate, predicate: statement.predicate };
  });
}

async function verifyRegistryLocalStatement(policy, execute, predicateType, matchesPredicate) {
  validatePolicy(policy);
  const subject = `${policy.registryRepository}@${policy.digest}`;
  const expectedSigner = `https://github.com/${policy.signerWorkflow}@${policy.signerRef}`;
  const expectedRun = `https://github.com/${policy.sourceRepository}/actions/runs/${policy.runId}/attempts/${policy.runAttempt}`;
  const result = await execute('gh', ['attestation', 'verify', `oci://${subject}`, '--bundle-from-oci',
    '--repo', policy.sourceRepository, '--signer-workflow', policy.signerWorkflow, '--source-digest', policy.sourceRevision,
    '--signer-digest', policy.signerRevision, '--source-ref', policy.sourceRef, '--cert-oidc-issuer', issuer,
    '--deny-self-hosted-runners', '--predicate-type', predicateType, '--limit', String(limit), '--format', 'json'],
  { timeoutMs: 60_000, maxBytes });
  requireReceipt(result?.ok === true, 'Registry-local GitHub attestation verification failed.');
  const entries = verifiedStatements(result.stdout, predicateType);
  requireReceipt(entries.some(({ subject: signed, certificate, predicate }) => signed.name === policy.registryRepository
    && signed.digest.sha256 === policy.digest.slice(7)
    && certificate.sourceRepositoryIdentifier === policy.sourceRepositoryId
    && certificate.sourceRepositoryDigest === policy.sourceRevision
    && certificate.sourceRepositoryRef === policy.sourceRef
    && certificate.buildSignerURI === expectedSigner
    && certificate.buildSignerDigest === policy.signerRevision
    && certificate.runInvocationURI === expectedRun
    && certificate.runnerEnvironment === 'github-hosted'
    && (!matchesPredicate || matchesPredicate(predicate))), 'The verified registry bundle does not bind the expected subject and run.');
  return { subject, sourceRevision: policy.sourceRevision, signerWorkflow: policy.signerWorkflow,
    runId: policy.runId, runAttempt: policy.runAttempt };
}

/** Read-only GHCR and Docker Hub build qualification using independently pinned identities. */
export async function verifyRegistryLocalBundle(expected, { execute = registryCommand } = {}) {
  return { status: 'registry_bundle_verified',
    ...await verifyRegistryLocalStatement({ ...expected }, execute, buildPredicateType) };
}

/** Verify a copy claim independently of its upstream build attestation. */
export async function verifyRegistryLocalStagedCopyBundle(expected, { execute = registryCommand } = {}) {
  const policy = { ...expected };
  requireReceipt(isHostedBundleRepository(policy.sourceRegistryRepository), 'An exact hosted copy source is required.');
  const predicate = createStagedCopyPredicate({ sourceRepository: policy.sourceRegistryRepository,
    destinationRepository: policy.registryRepository, digest: policy.digest });
  const outcome = await verifyRegistryLocalStatement(policy, execute, stagedCopyPredicateType,
    observed => matchesStagedCopyPredicate(observed, predicate));
  return { status: 'registry_copy_bundle_verified', ...outcome, source: `${policy.sourceRegistryRepository}@${policy.digest}` };
}
